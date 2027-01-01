//! Platform WebAuthn ceremony verification. Opaque server state is held by
//! the caller in a private, expiring, one-use Voyd record.
use super::{Error, Outcome, bind, crypto::decode};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, rc::Rc, time::Duration};
use voyd_runtime::Grants;
use webauthn_rs::prelude::{
    COSEAlgorithm, COSEKeyType, DiscoverableAuthentication, ECDSACurve, Passkey,
    PasskeyRegistration, PublicKeyCredential, RegisterPublicKeyCredential, Url, Uuid, Webauthn,
    WebauthnBuilder,
};

const FORMAT: &str = "webauthn-rs-v1";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RelyingParty {
    name: String,
    origin: String,
}

struct Party {
    rp: Webauthn,
    id: String,
    origin: String,
}

#[derive(Clone)]
pub(super) struct Parties(Rc<HashMap<String, Party>>);

impl Parties {
    pub(super) fn new(config: Vec<RelyingParty>) -> Result<Self> {
        ensure!(!config.is_empty(), "Expected at least one RP");
        let mut parties = HashMap::new();
        for RelyingParty { name, origin } in config {
            let url = Url::parse(&origin)?;
            let Some(domain) = url.domain() else {
                bail!("Expected a domain")
            };
            ensure!(
                name.len() <= 64
                    && !name.is_empty()
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    && !parties.contains_key(&name)
                    && origin.len() <= 2048
                    && url.origin().ascii_serialization() == origin
                    && (url.scheme() == "https"
                        || (url.scheme() == "http" && domain == "localhost")),
                "Invalid RP"
            );
            let rp = WebauthnBuilder::new(domain, &url)?
                .rp_name(&name)
                .timeout(Duration::from_secs(120))
                .build()?;
            parties.insert(
                name,
                Party {
                    rp,
                    id: domain.to_owned(),
                    origin,
                },
            );
        }
        Ok(Self(Rc::new(parties)))
    }

    fn get(&self, name: &str) -> Outcome<&Party> {
        self.0.get(name).ok_or(Error::Forbidden)
    }

    pub(super) fn install(&self, grants: &mut Grants, id: &str) -> Result<()> {
        let parties = self.clone();
        match id {
            "voyd.auth.passkey.register" => bind(
                grants,
                id,
                move |(name, handle, label, display): (String, String, String, String)| {
                    parties.get(&name)?.register(handle, label, display)
                },
            ),
            "voyd.auth.passkey.start" => bind(grants, id, move |(name,): (String,)| {
                parties.get(&name)?.start()
            }),
            "voyd.auth.passkey.enroll" => bind(
                grants,
                id,
                move |(name, state, proof): (String, String, Registration)| {
                    parties.get(&name)?.enroll(state, proof)
                },
            ),
            "voyd.auth.passkey.verify" => bind(
                grants,
                id,
                move |(name, state, record, proof): (String, String, Credential, Assertion)| {
                    parties.get(&name)?.verify(state, record, proof)
                },
            ),
            "voyd.auth.passkey.key" => {
                bind(grants, id, move |(name, credential): (String, String)| {
                    let party = parties.get(&name)?;
                    let hash = Sha256::new()
                        .chain_update(b"voyd.auth.credential.v2\0")
                        .chain_update(&party.id)
                        .chain_update(b"\0")
                        .chain_update(raw(&credential, 1023)?)
                        .finalize();
                    Ok(URL_SAFE_NO_PAD.encode(hash))
                })
            }
            _ => bail!("Unsupported passkey operation"),
        }
    }
}

#[derive(Serialize)]
struct Ceremony {
    options: Options,
    state: String,
}
#[derive(Serialize)]
struct Options {
    public_key: String,
}

#[derive(Serialize, Deserialize)]
struct State<T> {
    format: String,
    origin: String,
    handle: Option<String>,
    inner: T,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    id: String,
    handle: String,
    format: String,
    material: String,
}

#[derive(Deserialize)]
struct Registration {
    id: String,
    client_data_json: String,
    attestation_object: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attestation {
    fmt: String,
    att_stmt: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
struct Assertion {
    id: String,
    client_data_json: String,
    authenticator_data: String,
    signature: String,
    user_handle: String,
}

fn raw(value: &str, max: usize) -> Outcome<Vec<u8>> {
    if value.is_empty() || value.len() > (max * 4).div_ceil(3) {
        return Err(Error::Rejected);
    }
    URL_SAFE_NO_PAD.decode(value).map_err(|_| Error::Rejected)
}

fn encode<T: Serialize>(value: &T) -> Outcome<String> {
    serde_json::to_string(value).map_err(|_| Error::Unavailable)
}

impl Party {
    fn ceremony<T: Serialize>(
        &self,
        options: Value,
        inner: T,
        handle: Option<String>,
    ) -> Outcome<Ceremony> {
        let state = State {
            format: FORMAT.to_owned(),
            origin: self.origin.clone(),
            inner,
            handle,
        };
        Ok(Ceremony {
            options: Options {
                public_key: encode(&options)?,
            },
            state: encode(&state)?,
        })
    }
    fn state<T: DeserializeOwned>(&self, value: &str) -> Outcome<State<T>> {
        let state: State<T> = serde_json::from_str(value).map_err(|_| Error::InvalidRecord)?;
        if state.origin != self.origin || state.format != FORMAT {
            return Err(Error::InvalidRecord);
        }
        Ok(state)
    }

    fn register(&self, handle: String, label: String, display: String) -> Outcome<Ceremony> {
        let valid =
            |v: &str| (1..=256).contains(&v.len()) && !v.bytes().any(|b| b.is_ascii_control());
        if !valid(&label) || !valid(&display) {
            return Err(Error::InvalidInput);
        }
        let bytes = decode::<32>(&handle).ok_or(Error::InvalidInput)?;
        let uuid = Uuid::from_slice(&bytes[..16]).map_err(|_| Error::InvalidInput)?;
        let (options, state) = self
            .rp
            .start_passkey_registration(uuid, &label, &display, None)
            .map_err(|_| Error::Unavailable)?;
        let mut public =
            serde_json::to_value(options.public_key).map_err(|_| Error::Unavailable)?;
        // The browser helper never requests user verification method
        // details or any extension that can store data on an authenticator.
        if let Some(extensions) = public["extensions"].as_object_mut() {
            extensions.remove("uvm");
        }
        public["authenticatorSelection"]["residentKey"] = json!("required");
        public["authenticatorSelection"]["requireResidentKey"] = json!(true);
        self.ceremony(public, state, Some(URL_SAFE_NO_PAD.encode(uuid.as_bytes())))
    }

    fn start(&self) -> Outcome<Ceremony> {
        let (options, state) = self
            .rp
            .start_discoverable_authentication()
            .map_err(|_| Error::Unavailable)?;
        let mut public =
            serde_json::to_value(options.public_key).map_err(|_| Error::Unavailable)?;
        public
            .as_object_mut()
            .ok_or(Error::Unavailable)?
            .remove("extensions");
        self.ceremony(public, state, None)
    }

    // Reject third-party embedding even if a library would accept a signed
    // client-data object for this origin in an iframe.
    fn check(&self, encoded: &str) -> Outcome<()> {
        let data: Value =
            serde_json::from_slice(&raw(encoded, 8192)?).map_err(|_| Error::Rejected)?;
        if data["origin"] != self.origin
            || data.get("crossOrigin").is_some_and(|v| v != false)
            || data.get("topOrigin").is_some()
        {
            return Err(Error::Rejected);
        }
        Ok(())
    }

    fn enroll(&self, state: String, proof: Registration) -> Outcome<Credential> {
        let state = self.state::<PasskeyRegistration>(&state)?;
        let handle = state.handle.ok_or(Error::InvalidRecord)?;
        decode::<16>(&handle).ok_or(Error::InvalidRecord)?;
        self.check(&proof.client_data_json)?;
        raw(&proof.id, 1023)?;
        let object = raw(&proof.attestation_object, 131072)?;
        let statement: Attestation =
            serde_cbor_2::from_slice(&object).map_err(|_| Error::Rejected)?;
        if statement.fmt != "none" || !statement.att_stmt.is_empty() {
            return Err(Error::Rejected);
        }
        let reg:RegisterPublicKeyCredential=serde_json::from_value(json!({
          "type":"public-key","id":proof.id,"rawId":proof.id, "extensions":{},
          "response":{"clientDataJSON":proof.client_data_json,"attestationObject":proof.attestation_object}
        })).map_err(|_|Error::Rejected)?;
        let key = self
            .rp
            .finish_passkey_registration(&reg, &state.inner)
            .map_err(|_| Error::Rejected)?;
        // webauthn-rs imports and validates the public key. Require the
        // declared algorithm to agree with the concrete curve as well.
        let public = key.get_public_key();
        let supported = match (&public.type_, &public.key) {
            (COSEAlgorithm::ES256, COSEKeyType::EC_EC2(ec)) => ec.curve == ECDSACurve::SECP256R1,
            (COSEAlgorithm::ES384, COSEKeyType::EC_EC2(ec)) => ec.curve == ECDSACurve::SECP384R1,
            (COSEAlgorithm::RS256, COSEKeyType::RSA(rsa)) => rsa.n.len() == 256 && rsa.n[0] >= 128,
            _ => false,
        };
        if !supported || key.cred_id() != &reg.raw_id {
            return Err(Error::Rejected);
        }
        Ok(Credential {
            id: proof.id,
            handle,
            format: FORMAT.to_owned(),
            material: encode(&key)?,
        })
    }

    fn verify(
        &self,
        state: String,
        mut credential: Credential,
        proof: Assertion,
    ) -> Outcome<Credential> {
        let state = self.state::<DiscoverableAuthentication>(&state)?;
        if state.handle.is_some()
            || credential.format != FORMAT
            || decode::<16>(&credential.handle).is_none()
        {
            return Err(Error::InvalidRecord);
        }
        if proof.id != credential.id || proof.user_handle != credential.handle {
            return Err(Error::Rejected);
        }
        self.check(&proof.client_data_json)?;
        raw(&proof.id, 1023)?;
        raw(&proof.authenticator_data, 65536)?;
        raw(&proof.signature, 4096)?;
        let assertion:PublicKeyCredential=serde_json::from_value(json!({
            "type":"public-key","id":proof.id,"rawId":proof.id,"extensions":{},
            "response":{"clientDataJSON":proof.client_data_json,"authenticatorData":proof.authenticator_data,
              "signature":proof.signature,"userHandle":proof.user_handle}
        })).map_err(|_|Error::Rejected)?;
        let mut key: Passkey =
            serde_json::from_str(&credential.material).map_err(|_| Error::InvalidRecord)?;
        if key.cred_id() != &assertion.raw_id {
            return Err(Error::Rejected);
        }
        let result = self
            .rp
            .finish_discoverable_authentication_v2(&assertion, state.inner, &key)
            .map_err(|_| Error::Rejected)?;
        if !result.user_verified() || key.update_credential(&result).is_none() {
            return Err(Error::Rejected);
        }
        credential.material = encode(&key)?;
        Ok(credential)
    }
}
