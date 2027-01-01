use crate::{Error, Outcome, crypto::random};
use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{Error as HashError, SaltString},
};
use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
use serde::Deserialize;
use zeroize::Zeroizing;

const MAX_BYTES: usize = 65536;

#[derive(Deserialize)]
#[serde(tag = "$variant")]
pub(super) enum Encoded {
    Some { value: String },
    None,
}

pub(super) fn hash((secret,): (String,)) -> Outcome<String> {
    let secret = Zeroizing::new(secret);
    if secret.len() > MAX_BYTES {
        return Err(Error::InvalidInput);
    }
    let salt = SaltString::encode_b64(&random::<16>()?).map_err(|_| Error::Unavailable)?;
    let hash = Argon2::default()
        .hash_password(secret.as_bytes(), &salt)
        .map_err(|_| Error::Unavailable)?;
    Ok(hash.to_string())
}

pub(super) fn verify((secret, encoded): (String, Encoded)) -> Outcome<bool> {
    if secret.len() > MAX_BYTES {
        return Err(Error::Rejected);
    }
    let Encoded::Some { value } = encoded else {
        // Match the default work factor even for accounts without a password.
        hash((secret,))?;
        return Ok(false);
    };
    let secret = Zeroizing::new(secret);
    let (parsed, _) = parse(&value)?;
    match Argon2::default().verify_password(secret.as_bytes(), &parsed) {
        Ok(()) => Ok(true),
        Err(HashError::Password) => Ok(false),
        Err(_) => Err(Error::Unavailable),
    }
}

pub(super) fn needs_rehash((encoded,): (String,)) -> Outcome<bool> {
    Ok(parse(&encoded)?.1)
}

// Validate canonical PHC spelling and bound every cost before verification.
// The Node adapter uses the same v19, 16..32-byte salt and 32-byte output.
fn parse(value: &str) -> Outcome<(PasswordHash<'_>, bool)> {
    if value.len() > 160 {
        return Err(Error::InvalidRecord);
    }
    let parsed = PasswordHash::new(value).map_err(|_| Error::InvalidRecord)?;
    let parameter = |name| parsed.params.get_decimal(name).ok_or(Error::InvalidRecord);
    let m = parameter("m")?;
    let t = parameter("t")?;
    let p = parameter("p")?;
    let salt = parsed.salt.ok_or(Error::InvalidRecord)?;
    let hash = parsed.hash.ok_or(Error::InvalidRecord)?;
    let salt_len = STANDARD_NO_PAD
        .decode(salt.as_str())
        .map_err(|_| Error::InvalidRecord)?
        .len();
    if !(8192..=65536).contains(&m)
        || !(1..=4).contains(&t)
        || !(1..=4).contains(&p)
        || !(16..=32).contains(&salt_len)
        || hash.len() != 32
        || format!("$argon2id$v=19$m={m},t={t},p={p}${salt}${hash}") != value
    {
        return Err(Error::InvalidRecord);
    }
    Ok((parsed, m < 19456 || t < 2))
}
