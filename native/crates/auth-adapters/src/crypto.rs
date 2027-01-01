use crate::{Error, Outcome};
use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand::{Rng, RngCore, rngs::OsRng};
use serde::Serialize;
use sha2::{Digest, Sha256};
use totp_rs::{Algorithm, TOTP};
use zeroize::Zeroizing;

pub(super) fn random<const N: usize>() -> Outcome<[u8; N]> {
    let mut bytes = [0; N];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| Error::Unavailable)?;
    Ok(bytes)
}

pub(super) fn decode<const N: usize>(value: &str) -> Option<[u8; N]> {
    if value.len() != (N * 4).div_ceil(3) {
        return None;
    }
    URL_SAFE_NO_PAD.decode(value).ok()?.try_into().ok()
}

pub(super) fn generate(_: [String; 0]) -> Outcome<String> {
    Ok(URL_SAFE_NO_PAD.encode(random::<32>()?))
}

pub(super) fn valid(value: &str, max: usize) -> bool {
    (1..=max).contains(&value.len()) && !value.bytes().any(|b| b.is_ascii_control())
}

pub(super) fn digest((purpose, credential): (String, String)) -> Outcome<String> {
    if !valid(&purpose, 256) {
        return Err(Error::InvalidInput);
    }
    let raw = decode::<32>(&credential).ok_or(Error::Rejected)?;
    let hash = Sha256::new()
        .chain_update(b"voyd.auth.v2\0")
        .chain_update(purpose)
        .chain_update(b"\0")
        .chain_update(raw)
        .finalize();
    Ok(URL_SAFE_NO_PAD.encode(hash))
}

pub(super) fn derive(root: &[u8; 32], purpose: &str) -> anyhow::Result<Zeroizing<[u8; 32]>> {
    let mut key = Zeroizing::new([0; 32]);
    Hkdf::<Sha256>::new(None, root)
        .expand(format!("voyd.auth.{purpose}.v2").as_bytes(), &mut *key)
        .map_err(|_| anyhow::anyhow!("Adapter key unavailable"))?;
    Ok(key)
}

#[derive(Serialize)]
pub(super) struct Code {
    value: String,
    verifier: String,
}

fn mac(secret: &[u8; 32], key: &str, code: &str) -> Outcome<Hmac<Sha256>> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret).map_err(|_| Error::Unavailable)?;
    mac.update(key.as_bytes());
    mac.update(b"\0");
    mac.update(code.as_bytes());
    Ok(mac)
}

pub(super) fn code(secret: &[u8; 32], (key,): (String,)) -> Outcome<Code> {
    decode::<32>(&key).ok_or(Error::InvalidInput)?;
    let value = format!("{:06}", OsRng.gen_range(0..1_000_000));
    let tag = mac(secret, &key, &value)?.finalize().into_bytes();
    Ok(Code {
        value,
        verifier: URL_SAFE_NO_PAD.encode(tag),
    })
}

fn digits(code: &str) -> bool {
    code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit())
}

pub(super) fn verify(
    secret: &[u8; 32],
    (key, verifier, candidate): (String, String, String),
) -> Outcome<bool> {
    decode::<32>(&key).ok_or(Error::InvalidRecord)?;
    let tag = decode::<32>(&verifier).ok_or(Error::InvalidRecord)?;
    Ok(digits(&candidate) && mac(secret, &key, &candidate)?.verify_slice(&tag).is_ok())
}

#[derive(Serialize)]
pub(super) struct Seed {
    uri: String,
    sealed: String,
}

pub(super) fn seal(key: &[u8; 32], binding: &str, plaintext: &[u8]) -> Outcome<String> {
    let iv = random::<12>()?;
    let mut data = iv.to_vec();
    data.extend(
        Aes256Gcm::new(key.into())
            .encrypt(
                Nonce::from_slice(&iv),
                Payload {
                    msg: plaintext,
                    aad: binding.as_bytes(),
                },
            )
            .map_err(|_| Error::Unavailable)?,
    );
    Ok(format!("v2.{}", URL_SAFE_NO_PAD.encode(data)))
}

pub(super) fn unseal(key: &[u8; 32], binding: &str, encoded: &str) -> Outcome<Zeroizing<Vec<u8>>> {
    if encoded.len() > 32768 {
        return Err(Error::InvalidRecord);
    }
    let packed = encoded.strip_prefix("v2.").ok_or(Error::InvalidRecord)?;
    let data = URL_SAFE_NO_PAD
        .decode(packed)
        .map_err(|_| Error::InvalidRecord)?;
    if data.len() < 28 {
        return Err(Error::InvalidRecord);
    }
    Aes256Gcm::new(key.into())
        .decrypt(
            Nonce::from_slice(&data[..12]),
            Payload {
                msg: &data[12..],
                aad: binding.as_bytes(),
            },
        )
        .map(Zeroizing::new)
        .map_err(|_| Error::InvalidRecord)
}

pub(super) fn enroll(
    key: &[u8; 32],
    (issuer, label, binding): (String, String, String),
) -> Outcome<Seed> {
    if !valid(&issuer, 256)
        || !valid(&label, 256)
        || issuer.contains(':')
        || label.contains(':')
        || !valid(&binding, 1024)
    {
        return Err(Error::InvalidInput);
    }
    let otp = TOTP::new(
        Algorithm::SHA1,
        6,
        0,
        30,
        random::<20>()?.to_vec(),
        Some(issuer),
        label,
    )
    .map_err(|_| Error::InvalidInput)?;
    Ok(Seed {
        uri: otp.get_url(),
        sealed: seal(key, &binding, &otp.secret)?,
    })
}

pub(super) fn match_step(
    key: &[u8; 32],
    (encoded, binding, code, now): (String, String, String, String),
) -> Outcome<String> {
    if !digits(&code) {
        return Err(Error::Rejected);
    }
    if !valid(&binding, 1024) {
        return Err(Error::InvalidRecord);
    }
    let ms = now
        .parse::<u64>()
        .ok()
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or(Error::Unavailable)?;
    let raw = unseal(key, &binding, &encoded)?;
    if raw.len() != 20 {
        return Err(Error::InvalidRecord);
    }
    let otp = TOTP::new(Algorithm::SHA1, 6, 0, 30, raw.to_vec(), None, String::new())
        .map_err(|_| Error::InvalidRecord)?;
    let current = ms / 30000;
    let mut accepted = None;
    for step in current.saturating_sub(1)..=current + 1 {
        if otp.check(&code, step * 30) {
            accepted = Some(step);
        }
    }
    accepted.map(|step| step.to_string()).ok_or(Error::Rejected)
}
