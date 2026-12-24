//! Signs Bell Vault messages with FIPS 204 ML-DSA-44.
//!
//! The context is fixed to `bell-vault-v2`. The secret key stays off stdout
//! except for `keygen`, which the judge script captures and does not print.

use fips204::ml_dsa_44::{self, PrivateKey, PublicKey};
use fips204::traits::{SerDes, Signer, Verifier};
use std::env;
use std::io::{self, Read, Write};

const CONTEXT: &[u8] = b"bell-vault-v2";

fn main() {
    if let Err(err) = run() {
        let _ = writeln!(io::stderr(), "{err}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = env::args().skip(1);
    match args.next().as_deref() {
        Some("keygen") => {
            let (public, secret) = ml_dsa_44::try_keygen().map_err(str::to_string)?;
            println!("{}", hex_encode(&public.into_bytes()));
            println!("{}", hex_encode(&secret.into_bytes()));
            Ok(())
        }
        Some("sign") => {
            let message_hex = args.next().ok_or("usage: bell_sign sign <message-hex>")?;
            let mut secret_hex = String::new();
            io::stdin()
                .read_to_string(&mut secret_hex)
                .map_err(|err| err.to_string())?;
            let secret_bytes = hex_decode(secret_hex.trim())?;
            let secret = PrivateKey::try_from_bytes(to_array(secret_bytes)?)
                .map_err(|_| "secret key".to_string())?;
            let message = hex_decode(&message_hex)?;
            let signature = secret
                .try_sign(&message, CONTEXT)
                .map_err(str::to_string)?;
            if signature.len() != 2420 {
                return Err(format!("sig len {}", signature.len()));
            }
            println!("{}", hex_encode(&signature));
            Ok(())
        }
        Some("verify") => {
            let public_hex = args.next().ok_or("public key hex")?;
            let message_hex = args.next().ok_or("message hex")?;
            let signature_hex = args.next().ok_or("signature hex")?;
            let public = PublicKey::try_from_bytes(to_array(hex_decode(&public_hex)?)?)
                .map_err(|_| "public key".to_string())?;
            let ok = public.verify(
                &hex_decode(&message_hex)?,
                &to_array(hex_decode(&signature_hex)?)?,
                CONTEXT,
            );
            if ok {
                println!("ok");
                Ok(())
            } else {
                Err("reject".into())
            }
        }
        _ => Err("usage: bell_sign keygen | sign <message-hex> | verify <pk> <msg> <sig>".into()),
    }
}

fn to_array<const N: usize>(bytes: Vec<u8>) -> Result<[u8; N], String> {
    bytes
        .try_into()
        .map_err(|bytes: Vec<u8>| format!("expected {N} bytes, got {}", bytes.len()))
}

fn hex_encode(bytes: &[u8]) -> String {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(H[(byte >> 4) as usize] as char);
        out.push(H[(byte & 0xf) as usize] as char);
    }
    out
}

fn hex_decode(text: &str) -> Result<Vec<u8>, String> {
    let text = text.trim();
    if text.len() % 2 != 0 {
        return Err("odd hex".into());
    }
    let mut out = Vec::with_capacity(text.len() / 2);
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let hi = hex_val(bytes[i])?;
        let lo = hex_val(bytes[i + 1])?;
        out.push((hi << 4) | lo);
        i += 2;
    }
    Ok(out)
}

fn hex_val(byte: u8) -> Result<u8, String> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err("hex digit".into()),
    }
}
