//! Use the same password preparation and Argon2id cost for local sign-in and recovery.
use anyhow::Result;
use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{Error, SaltString},
};
use rand::rngs::OsRng;
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

pub(super) fn prepare(input: &str) -> Option<Zeroizing<String>> {
    if input.len() > 4096 {
        return None;
    }
    let value = Zeroizing::new(input.nfc().collect::<String>());
    let length = value.chars().count();
    if !(15..=1024).contains(&length) {
        return None;
    }
    Some(value)
}

pub(super) fn allowed(password: &str, email: &str) -> bool {
    // Avoid a composition rule. Accept generated passwords and passphrases alike.
    let lower = Zeroizing::new(password.trim().to_lowercase());
    let name = email.split('@').next().unwrap_or_default();
    let bytes = lower.as_bytes();
    // Include common repetitions such as passwordpassword, short PINs
    // repeated to meet the minimum length and single repeated characters.
    let repeated = (1..=10.min(bytes.len() / 2))
        .any(|period| bytes[period..] == bytes[..bytes.len() - period]);
    lower.chars().nth(1).is_some()
        && !repeated
        && lower.as_str() != email
        && lower.as_str() != name
        && !matches!(
            lower.as_str(),
            "password1234567"
                | "password12345678"
                | "password123456789"
                | "123456789012345"
                | "1234567890123456"
                | "qwertyuiopasdfghjkl"
        )
}

pub(crate) fn hash(password: &str) -> Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Ok(Argon2::default()
        .hash_password(password.as_bytes(), &salt)?
        .to_string())
}

pub(crate) fn verify(password: &str, encoded: Option<&str>) -> Result<bool> {
    let Some(encoded) = encoded else {
        // Keep the expensive work for an unknown email or a federated-only account.
        let _ = hash(password)?;
        return Ok(false);
    };
    let parsed = PasswordHash::new(encoded)?;
    match Argon2::default().verify_password(password.as_bytes(), &parsed) {
        Ok(()) => Ok(true),
        Err(Error::Password) => Ok(false),
        Err(other) => Err(other.into()),
    }
}
