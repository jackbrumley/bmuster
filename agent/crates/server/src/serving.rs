//! Whether this server answers on this computer, and over http or https
//! (SPEC-ADMIN-SAFETY part 7). Settings turns local network mode on and off
//! without touching `server.env`, so only the running server knows.

use crate::config::Listen;
use serde::Deserialize;
use std::net::IpAddr;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(3);

/// The part of GET /readyz every answer has, ready or not.
#[derive(Deserialize)]
struct Readiness {
    #[allow(dead_code)] // Only that it is there: another program's answer has none.
    status: String,
}

/// Asks the server at `host`; what it answered over, or `None` when it did
/// not answer as BMuster.
pub fn ask(host: IpAddr, port: u16) -> Option<Listen> {
    [false, true]
        .into_iter()
        .map(|https| Listen { port, https })
        .find(|listen| answers(&format!("{}/readyz", crate::address::url(host, *listen))))
}

/// The certificate is not checked: it is the server's own, made here, and
/// this only asks which of the two it speaks. Nothing is sent but the
/// request, and nothing in the answer is trusted.
fn answers(url: &str) -> bool {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .max_redirects(0)
        .http_status_as_error(false)
        .proxy(None)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .disable_verification(true)
                .build(),
        )
        .build()
        .into();
    let Ok(response) = agent.get(url).call() else {
        return false;
    };
    crate::updates::download::read_limited(response.into_body().into_reader(), 4096)
        .is_ok_and(|body| serde_json::from_slice::<Readiness>(&body).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read as _, Write as _};
    use std::net::TcpListener;

    const HERE: IpAddr = IpAddr::V4(std::net::Ipv4Addr::LOCALHOST);

    /// A server on a free port that gives every connection the same answer.
    fn answering(body: &'static str) -> u16 {
        let listener = TcpListener::bind((HERE, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 1024]);
                let _ = write!(
                    stream,
                    "HTTP/1.1 503 Not Ready\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        port
    }

    #[test]
    fn as11_a_server_that_answers_over_http_is_http_even_before_it_is_ready() {
        let port = answering(r#"{"status":"not-ready"}"#);
        assert_eq!(ask(HERE, port), Some(Listen { port, https: false }));
    }

    #[test]
    fn as11_another_program_on_the_port_is_not_the_server() {
        assert_eq!(ask(HERE, answering("<html></html>")), None);
    }

    #[test]
    fn as11_nothing_on_the_port_is_no_answer() {
        let listener = TcpListener::bind((HERE, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert_eq!(ask(HERE, port), None);
    }
}
