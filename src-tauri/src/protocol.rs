//! Sandboxed `magick://` protocol responses. Never serves arbitrary filesystem paths.

use tauri::http::{Method, Request, Response};

fn trusted_origin(origin: &str) -> bool {
    matches!(origin, "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost")
        || (cfg!(debug_assertions) && matches!(origin, "http://localhost:1421" | "http://127.0.0.1:1421"))
}

pub fn request_allowed(label: &str, request: &Request<Vec<u8>>) -> bool {
    label == "main"
        && matches!(*request.method(), Method::GET | Method::HEAD)
        && request.headers().get("Origin").map_or(true, |origin| origin.to_str().is_ok_and(trusted_origin))
}

pub fn respond(request: &Request<Vec<u8>>, status: u16, mime: &str, body: Vec<u8>, cache: bool) -> Response<Vec<u8>> {
    let mut response = Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header(
            "Content-Security-Policy",
            "sandbox; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )
        .header("Vary", "Origin")
        .header("Cache-Control", if cache { "private, max-age=604800" } else { "no-store" });
    if let Some(origin) = request.headers().get("Origin").and_then(|v| v.to_str().ok()).filter(|v| trusted_origin(v)) {
        response = response.header("Access-Control-Allow-Origin", origin);
    }
    response
        .body(if request.method() == Method::HEAD { vec![] } else { body })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(origin: &str) -> Request<Vec<u8>> {
        Request::builder().uri("http://magick.localhost/img/abc").header("Origin", origin).body(vec![]).unwrap()
    }

    #[test]
    fn untrusted_origins_and_writes_are_rejected() {
        assert!(request_allowed("main", &req("http://tauri.localhost")));
        assert!(!request_allowed("other", &req("http://tauri.localhost")));
        assert!(!request_allowed("main", &req("https://evil.example")));
        assert!(!request_allowed("main", &req("null")));
        let post = Request::builder().method(Method::POST).body(vec![]).unwrap();
        assert!(!request_allowed("main", &post));
    }

    #[test]
    fn sandbox_headers_applied() {
        let resp = respond(&req("http://tauri.localhost"), 200, "image/png", b"png".to_vec(), false);
        assert_eq!(resp.headers()["X-Content-Type-Options"], "nosniff");
        let csp = resp.headers()["Content-Security-Policy"].to_str().unwrap();
        assert!(csp.contains("sandbox;"));
        assert!(!csp.contains("allow-scripts"));
    }
}
