//! What to do about a failed command (SPEC-OLDER-WINDOWS). The error says
//! what went wrong; this adds the next step, for the failures an
//! administrator can fix: the join code, the address, the network, the
//! certificate.

use bmuster_protocol::RefusalReason;
use rustls::CertificateError;
use std::fmt;
use std::io::ErrorKind;

const NEW_CODE: &str =
    "Make a new join code on the console's Add machine page, then run the command it shows.";
const CLOCK: &str = "Check this machine's date and time, then try again.";
const REACH: &str = "Check that a firewall, a VPN or a proxy does not block this machine, and \
     that the server is running. The address must open in a browser on this machine.";

/// The server answered, and said no.
#[derive(Debug)]
pub struct EnrolmentRefused {
    pub reason: RefusalReason,
    pub message: String,
}

impl fmt::Display for EnrolmentRefused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "the server refused enrolment: {} ({})",
            self.message, self.reason
        )
    }
}

impl std::error::Error for EnrolmentRefused {}

/// The next step for `error`, if there is one to give.
pub fn for_error(error: &anyhow::Error) -> Option<&'static str> {
    error.chain().find_map(|cause| {
        if let Some(refused) = cause.downcast_ref::<EnrolmentRefused>() {
            return for_refusal(refused.reason);
        }
        cause.downcast_ref::<ureq::Error>().and_then(for_connection)
    })
}

fn for_refusal(reason: RefusalReason) -> Option<&'static str> {
    match reason {
        RefusalReason::InvalidCode | RefusalReason::ExpiredCode | RefusalReason::UsedCode => {
            Some(NEW_CODE)
        }
        RefusalReason::StaleTimestamp | RefusalReason::ReplayedTimestamp => Some(CLOCK),
        RefusalReason::BadRequest
        | RefusalReason::BadSignature
        | RefusalReason::UnknownMachine
        | RefusalReason::Revoked => None,
    }
}

fn for_connection(error: &ureq::Error) -> Option<&'static str> {
    match error {
        ureq::Error::HostNotFound => Some(
            "This machine cannot find that name. Check the address for typing mistakes, and \
             that this machine's DNS knows it.",
        ),
        ureq::Error::Timeout(_) | ureq::Error::ConnectionFailed => Some(REACH),
        ureq::Error::Rustls(tls) => Some(for_tls(tls)),
        ureq::Error::Io(io) => {
            let tls = io
                .get_ref()
                .and_then(|inner| inner.downcast_ref::<rustls::Error>());
            match (tls, io.kind()) {
                (Some(tls), _) => Some(for_tls(tls)),
                (None, ErrorKind::ConnectionRefused) => Some(
                    "The machine at that address answered, but nothing listens on that port. \
                     Check the port in the address, and that the server is running.",
                ),
                (None, _) => Some(REACH),
            }
        }
        _ => None,
    }
}

fn for_tls(error: &rustls::Error) -> &'static str {
    match error {
        rustls::Error::InvalidCertificate(certificate) => match certificate {
            // Only the pin check gives this one (see `tls`).
            CertificateError::ApplicationVerificationFailure => {
                "The server's certificate is not the one this command names. If the server \
                 made a new certificate, copy the command from the Add machine page again. If \
                 it did not, something between this machine and the server is answering for it."
            }
            CertificateError::Expired
            | CertificateError::ExpiredContext { .. }
            | CertificateError::NotValidYet
            | CertificateError::NotValidYetContext { .. } => {
                "The certificate's dates do not fit this machine's clock. Check the date and \
                 time here first, then the certificate on the server or its proxy."
            }
            CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
                "The certificate is for another name. Use the address the certificate was made \
                 for, the one that opens in a browser without a warning."
            }
            _ => {
                "This machine does not trust the server's certificate. In local network mode, \
                 copy the whole command from the Add machine page, with --pin-cert. Otherwise \
                 check the certificate on the server or its proxy, and install Windows or \
                 Linux updates here: an old machine may not know a newer authority."
            }
        },
        _ => {
            "The address answered, but not with a secure connection BMuster can use. Check \
             that it is the server's https address, and that its proxy allows TLS 1.2 or 1.3."
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context as _;

    fn advice(error: ureq::Error) -> Option<&'static str> {
        for_error(
            &Err::<(), _>(error)
                .context("could not reach https://example.com")
                .context("nothing was installed")
                .unwrap_err(),
        )
    }

    #[test]
    fn a_code_that_no_longer_works_leads_to_a_new_one() {
        for reason in [
            RefusalReason::InvalidCode,
            RefusalReason::ExpiredCode,
            RefusalReason::UsedCode,
        ] {
            let error = anyhow::Error::new(EnrolmentRefused {
                reason,
                message: "No.".into(),
            })
            .context("nothing was installed");
            assert_eq!(for_error(&error), Some(NEW_CODE));
        }
    }

    #[test]
    fn a_connection_that_fails_says_where_to_look() {
        assert!(advice(ureq::Error::HostNotFound).is_some_and(|text| text.contains("DNS")));
        let refused = std::io::Error::from(ErrorKind::ConnectionRefused);
        assert!(advice(ureq::Error::Io(refused)).is_some_and(|text| text.contains("port")));
        let reset = std::io::Error::from(ErrorKind::ConnectionReset);
        assert_eq!(advice(ureq::Error::Io(reset)), Some(REACH));
    }

    #[test]
    fn a_certificate_problem_is_found_inside_the_io_error() {
        let wrapped = |certificate| {
            ureq::Error::Io(std::io::Error::new(
                ErrorKind::InvalidData,
                rustls::Error::InvalidCertificate(certificate),
            ))
        };
        assert!(
            advice(wrapped(CertificateError::ApplicationVerificationFailure))
                .is_some_and(|text| text.contains("Add machine page again"))
        );
        assert!(
            advice(wrapped(CertificateError::Expired)).is_some_and(|text| text.contains("clock"))
        );
        assert!(advice(wrapped(CertificateError::UnknownIssuer))
            .is_some_and(|text| text.contains("--pin-cert")));
    }

    #[test]
    fn anything_else_gets_no_guess() {
        assert_eq!(for_error(&anyhow::anyhow!("the disk is full")), None);
    }
}
