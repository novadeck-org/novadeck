//! A PID can be reused. Authenticate the process on the other end of each
//! socket with the kernel's audit token. Confirm on macOS that libuv's two
//! stdio socketpairs both identify the parent before enabling this in a release.
use objc2_core_foundation::{CFData, CFDictionary, CFNumber, CFRetained, CFString, CFType, Type};
use objc2_security::{
    SecCSFlags, SecCode, SecCodeSignatureFlags, SecRequirement, errSecCSUnsigned as UNSIGNED,
    kSecCSSigningInformation, kSecCodeInfoFlags, kSecCodeInfoIdentifier,
    kSecCodeInfoTeamIdentifier, kSecGuestAttributeAudit,
};
use std::{
    io,
    os::fd::RawFd,
    ptr::{self, NonNull},
};

pub const HOST: &str = "dev.mzpk.novadeck";
pub const LAUNCHER: &str = "novadeck-computer-use";
pub const HELPER: &str = "dev.mzpk.novadeck.computer-use";

pub struct Identity {
    pub id: String,
    team: String,
}

fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Couldn't verify the desktop helper's signature.",
    )
}

// SAFETY: Each caller supplies a Security.framework Create or Copy function,
// which transfers one reference on success.
unsafe fn copied<T: Type>(copy: impl FnOnce(NonNull<*mut T>) -> i32) -> io::Result<CFRetained<T>> {
    let mut value = ptr::null_mut();
    if copy(NonNull::from(&mut value)) != 0 {
        return Err(denied());
    }
    Ok(unsafe { CFRetained::from_raw(NonNull::new(value).ok_or_else(denied)?) })
}

impl Identity {
    /// Only a demonstrably unsigned or ad hoc development binary can use stdin
    /// directly. A failed signing enquiry never selects development mode.
    pub fn current() -> io::Result<Option<Self>> {
        // SAFETY: The output pointers belong to copied; all Create/Copy results
        // live through the calls that borrow them. Signing info maps CFString
        // keys to CF values; check each value's type before use.
        unsafe {
            let code = copied(|out| SecCode::copy_self(SecCSFlags(0), out))?;
            match code.check_validity(SecCSFlags(0), None) {
                UNSIGNED => return Ok(None),
                0 => (),
                _ => return Err(denied()),
            }
            let file = copied(|out| code.copy_static_code(SecCSFlags(0), out.cast()))?;
            let info: CFRetained<CFDictionary> = copied(|out| {
                SecCode::copy_signing_information(
                    &file,
                    SecCSFlags(kSecCSSigningInformation),
                    out.cast(),
                )
            })?;
            let info = info.cast_unchecked::<CFString, CFType>();
            let string = |key| {
                info.get(key)
                    .and_then(|v| v.downcast::<CFString>().ok())
                    .map(|s| s.to_string())
            };
            let Some(team) = string(kSecCodeInfoTeamIdentifier) else {
                let flags = info
                    .get(kSecCodeInfoFlags)
                    .and_then(|v| v.downcast::<CFNumber>().ok())
                    .and_then(|n| n.as_i32())
                    .ok_or_else(denied)?;
                return if SecCodeSignatureFlags(flags as u32).contains(SecCodeSignatureFlags::Adhoc)
                {
                    Ok(None)
                } else {
                    Err(denied())
                };
            };
            let id = string(kSecCodeInfoIdentifier).ok_or_else(denied)?;
            if team.is_empty()
                || !team.bytes().all(|b| b.is_ascii_alphanumeric())
                || !matches!(id.as_str(), LAUNCHER | HELPER)
            {
                return Err(denied());
            }
            let identity = Self { id, team };
            identity.check(&code, &identity.id)?;
            Ok(Some(identity))
        }
    }

    fn check(&self, code: &SecCode, expected: &str) -> io::Result<()> {
        let rule = CFString::from_str(&format!(
            r#"anchor apple generic and identifier "{expected}" and certificate leaf[subject.OU] = "{}""#,
            self.team
        ));
        // SAFETY: The requirement and code remain live for the entire check.
        unsafe {
            let requirement =
                copied(|out| SecRequirement::create_with_string(&rule, SecCSFlags(0), out))?;
            if code.check_validity(SecCSFlags(0), Some(&requirement)) != 0 {
                return Err(denied());
            }
        }
        Ok(())
    }

    pub fn peer(&self, fd: RawFd, expected: &str) -> io::Result<()> {
        // audit_token_t is eight 32-bit words. Ask libc to decode the PID.
        let mut token = [0u32; 8];
        let size = size_of_val(&token) as libc::socklen_t;
        let mut len = size;
        // SAFETY: getsockopt receives the size of the actual buffer. No token
        // field is read until the kernel has returned a complete token.
        unsafe {
            if libc::getsockopt(
                fd,
                libc::SOL_LOCAL,
                libc::LOCAL_PEERTOKEN,
                token.as_mut_ptr().cast(),
                &mut len,
            ) != 0
                || len != size
            {
                return Err(denied());
            }
            if expected == HOST && audit_token_to_pid(AuditToken(token)) != libc::getppid() {
                return Err(denied());
            }
            let bytes = CFData::from_bytes(std::slice::from_raw_parts(
                token.as_ptr().cast(),
                size as usize,
            ));
            let attributes = CFDictionary::from_slices(&[kSecGuestAttributeAudit], &[&*bytes]);
            let code = copied(|out| {
                SecCode::copy_guest_with_attributes(
                    None,
                    Some(attributes.as_opaque()),
                    SecCSFlags(0),
                    out,
                )
            })?;
            self.check(&code, expected)
        }
    }
}

#[repr(C)]
struct AuditToken([u32; 8]);

#[link(name = "bsm")]
unsafe extern "C" {
    fn audit_token_to_pid(token: AuditToken) -> libc::pid_t;
}

/// There is no public API for asking which process is responsible. This
/// optional, read-only query is a guard; it never changes responsibility.
pub fn responsible() -> bool {
    // SAFETY: This is the libSystem query's pid_t -> pid_t ABI. No symbol or
    // an unexpected answer leaves the signed helper unable to request access.
    unsafe {
        let symbol = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"responsibility_get_pid_responsible_for_pid".as_ptr(),
        );
        if symbol.is_null() {
            return false;
        }
        let query: unsafe extern "C" fn(libc::pid_t) -> libc::pid_t = std::mem::transmute(symbol);
        query(libc::getpid()) == libc::getpid()
    }
}

#[test]
fn rejects_a_local_socket_without_the_expected_identity() {
    use std::os::{fd::AsRawFd, unix::net::UnixStream};
    let (a, b) = UnixStream::pair().unwrap();
    let identity = Identity {
        id: LAUNCHER.to_owned(),
        team: "TESTTEAM01".to_owned(),
    };
    for (peer, id) in [(&a, HOST), (&a, HELPER), (&b, LAUNCHER)] {
        assert_eq!(
            identity.peer(peer.as_raw_fd(), id).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
    }
}
