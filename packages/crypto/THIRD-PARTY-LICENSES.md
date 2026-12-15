# Third-party code in the WebAssembly module

`pkg/up_crypto_bg.wasm` is compiled from the crates below (the build's
dependency graph for `wasm32-unknown-unknown`; procedural macros run at build
time and are marked). Each is used under the licence its authors publish it
under; where a crate offers a choice, Up takes it under any of the offered
licences that is compatible with the AGPL-3.0. The combined module is
distributed under the AGPL-3.0-only (see `LICENSE` at the repository root).

Regenerate after any change to `rust/Cargo.lock`, inside the build image:

```bash
cargo tree --locked --target wasm32-unknown-unknown -e normal --prefix none --format "{p}|{l}|{r}" | sort -u
```

| Crate | Licence | Source |
|---|---|---|
| aead v0.6.1 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| aes v0.9.4 | MIT OR Apache-2.0 | https://github.com/RustCrypto/block-ciphers |
| aes-gcm-siv v0.12.1 | MIT OR Apache-2.0 | https://github.com/RustCrypto/AEADs |
| anyhow v1.0.105 | MIT OR Apache-2.0 | https://github.com/dtolnay/anyhow |
| assert_matches v1.5.0 | MIT/Apache-2.0 | https://github.com/murarth/assert_matches |
| async-trait v0.1.92 (proc-macro) | MIT OR Apache-2.0 | https://github.com/dtolnay/async-trait |
| bitflags v2.13.2 | MIT OR Apache-2.0 | https://github.com/bitflags/bitflags |
| block-buffer v0.10.4 | MIT OR Apache-2.0 | https://github.com/RustCrypto/utils |
| block-buffer v0.12.2 | MIT OR Apache-2.0 | https://github.com/RustCrypto/utils |
| block-padding v0.4.2 | MIT OR Apache-2.0 | https://github.com/RustCrypto/utils |
| bumpalo v3.20.4 | MIT OR Apache-2.0 | https://github.com/fitzgen/bumpalo |
| bytes v1.12.2 | MIT | https://github.com/tokio-rs/bytes |
| cbc v0.2.1 | MIT OR Apache-2.0 | https://github.com/RustCrypto/block-modes |
| cfg-if v1.0.5 | MIT OR Apache-2.0 | https://github.com/rust-lang/cfg-if |
| chacha20 v0.10.2 | MIT OR Apache-2.0 | https://github.com/RustCrypto/stream-ciphers |
| chacha20poly1305 v0.11.0 | Apache-2.0 OR MIT | https://github.com/RustCrypto/AEADs |
| cipher v0.5.2 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| cmov v0.5.4 | Apache-2.0 OR MIT | https://github.com/RustCrypto/utils |
| const-oid v0.10.3 | Apache-2.0 OR MIT | https://github.com/RustCrypto/formats |
| const-str v1.1.0 | MIT | https://github.com/Nugine/const-str |
| cpubits v0.1.1 | MIT OR Apache-2.0 | https://github.com/RustCrypto/utils |
| crossbeam-deque v0.8.8 | MIT OR Apache-2.0 | https://github.com/crossbeam-rs/crossbeam |
| crossbeam-epoch v0.9.21 | MIT OR Apache-2.0 | https://github.com/crossbeam-rs/crossbeam |
| crossbeam-utils v0.8.23 | MIT OR Apache-2.0 | https://github.com/crossbeam-rs/crossbeam |
| crypto-common v0.1.7 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| crypto-common v0.2.2 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| ctr v0.10.1 | MIT OR Apache-2.0 | https://github.com/RustCrypto/block-modes |
| ctutils v0.4.9 | Apache-2.0 OR MIT | https://github.com/RustCrypto/utils |
| curve25519-dalek v4.1.3 | BSD-3-Clause | https://github.com/dalek-cryptography/curve25519-dalek/tree/main/curve25519-dalek |
| curve25519-dalek v5.1.0 | BSD-3-Clause | https://github.com/dalek-cryptography/curve25519-dalek/tree/main/curve25519-dalek |
| data-encoding v2.11.1 | MIT | https://github.com/ia0/data-encoding |
| data-encoding-macro v0.1.21 | MIT | https://github.com/ia0/data-encoding |
| data-encoding-macro-internal v0.1.19 (proc-macro) | MIT | https://github.com/ia0/data-encoding |
| derive-where v1.7.0 (proc-macro) | MIT OR Apache-2.0 | https://github.com/ModProg/derive-where |
| derive_more v2.1.1 | MIT | https://github.com/JelteF/derive_more |
| derive_more-impl v2.1.1 (proc-macro) | MIT | https://github.com/JelteF/derive_more |
| digest v0.10.7 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| digest v0.11.3 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| displaydoc v0.2.7 (proc-macro) | MIT OR Apache-2.0 | https://github.com/yaahc/displaydoc |
| ed25519 v2.2.3 | Apache-2.0 OR MIT | https://github.com/RustCrypto/signatures/tree/master/ed25519 |
| ed25519-dalek v2.2.0 | BSD-3-Clause | https://github.com/dalek-cryptography/curve25519-dalek/tree/main/ed25519-dalek |
| either v1.19.0 | MIT OR Apache-2.0 | https://github.com/rayon-rs/either |
| equivalent v1.0.3 | Apache-2.0 OR MIT | https://github.com/indexmap-rs/equivalent |
| futures-core v0.3.34 | MIT OR Apache-2.0 | https://github.com/rust-lang/futures-rs |
| futures-task v0.3.34 | MIT OR Apache-2.0 | https://github.com/rust-lang/futures-rs |
| futures-util v0.3.34 | MIT OR Apache-2.0 | https://github.com/rust-lang/futures-rs |
| generic-array v0.14.7 | MIT | https://github.com/fizyk20/generic-array.git |
| getrandom v0.2.17 | MIT OR Apache-2.0 | https://github.com/rust-random/getrandom |
| getrandom v0.3.4 | MIT OR Apache-2.0 | https://github.com/rust-random/getrandom |
| getrandom v0.4.4 | MIT OR Apache-2.0 | https://github.com/rust-random/getrandom |
| ghash v0.6.0 | Apache-2.0 OR MIT | https://github.com/RustCrypto/universal-hashes |
| hashbrown v0.17.2 | MIT OR Apache-2.0 | https://github.com/rust-lang/hashbrown |
| hax-lib v0.3.7 | Apache-2.0 | https://github.com/hacspec/hax |
| hax-lib v0.5.0 | Apache-2.0 | https://github.com/pereq-dev/hax |
| hax-lib-macros v0.3.7 (proc-macro) | Apache-2.0 | https://github.com/hacspec/hax |
| hax-lib-macros v0.5.0 (proc-macro) | Apache-2.0 | https://github.com/pereq-dev/hax |
| hex v0.4.3 | MIT OR Apache-2.0 | https://github.com/KokaKiwi/rust-hex |
| hkdf v0.13.0 | MIT OR Apache-2.0 | https://github.com/RustCrypto/KDFs/ |
| hmac v0.13.0 | MIT OR Apache-2.0 | https://github.com/RustCrypto/MACs |
| hpke-rs v0.7.0 | MPL-2.0 | https://github.com/celabshq/libcrux |
| hpke-rs-crypto v0.7.0 | MPL-2.0 | https://github.com/celabshq/libcrux |
| hybrid-array v0.4.16 | MIT OR Apache-2.0 | https://github.com/RustCrypto/hybrid-array |
| indexmap v2.14.2 | Apache-2.0 OR MIT | https://github.com/indexmap-rs/indexmap |
| inout v0.2.6 | MIT OR Apache-2.0 | https://github.com/RustCrypto/utils |
| itertools v0.15.0 | MIT OR Apache-2.0 | https://github.com/rust-itertools/itertools |
| js-sys v0.3.107 | MIT OR Apache-2.0 | https://github.com/wasm-bindgen/wasm-bindgen/tree/master/crates/js-sys |
| libc v0.2.191 | MIT OR Apache-2.0 | https://github.com/rust-lang/libc |
| libcrux-hacl-rs v0.0.5 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-hmac v0.0.8 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-intrinsics v0.0.8 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-macros v0.0.3 (proc-macro) | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-ml-kem v0.0.10 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-platform v0.0.3 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-secrets v0.0.6 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-sha2 v0.0.8 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-sha3 v0.0.10 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libcrux-traits v0.0.8 | Apache-2.0 | https://github.com/cryspen/libcrux |
| libsignal-core v0.1.0 (libsignal v0.109.2) | AGPL-3.0-only | https://github.com/signalapp/libsignal |
| libsignal-debug v0.1.0 (libsignal v0.109.2) | AGPL-3.0-only | https://github.com/signalapp/libsignal |
| libsignal-protocol v0.1.0 (libsignal v0.109.2) | AGPL-3.0-only | https://github.com/signalapp/libsignal |
| log v0.4.35 | MIT OR Apache-2.0 | https://github.com/rust-lang/log |
| num_enum v0.7.6 | BSD-3-Clause OR MIT OR Apache-2.0 | https://github.com/illicitonion/num_enum |
| num_enum_derive v0.7.6 (proc-macro) | BSD-3-Clause OR MIT OR Apache-2.0 | https://github.com/illicitonion/num_enum |
| pin-project-lite v0.2.19 | Apache-2.0 OR MIT | https://github.com/taiki-e/pin-project-lite |
| poly1305 v0.9.1 | Apache-2.0 OR MIT | https://github.com/RustCrypto/universal-hashes |
| polyval v0.7.3 | Apache-2.0 OR MIT | https://github.com/RustCrypto/universal-hashes |
| ppv-lite86 v0.2.21 | MIT OR Apache-2.0 | https://github.com/cryptocorrosion/cryptocorrosion |
| proc-macro-crate v3.5.0 | MIT OR Apache-2.0 | https://github.com/bkchr/proc-macro-crate |
| proc-macro2 v1.0.107 | MIT OR Apache-2.0 | https://github.com/dtolnay/proc-macro2 |
| prost v0.14.6 | Apache-2.0 | https://github.com/tokio-rs/prost |
| prost-derive v0.14.6 (proc-macro) | Apache-2.0 | https://github.com/tokio-rs/prost |
| quote v1.0.47 | MIT OR Apache-2.0 | https://github.com/dtolnay/quote |
| rand v0.10.5 | MIT OR Apache-2.0 | https://github.com/rust-random/rand |
| rand v0.9.5 | MIT OR Apache-2.0 | https://github.com/rust-random/rand |
| rand_chacha v0.9.0 | MIT OR Apache-2.0 | https://github.com/rust-random/rand |
| rand_core v0.10.1 | MIT OR Apache-2.0 | https://github.com/rust-random/rand_core |
| rand_core v0.9.5 | MIT OR Apache-2.0 | https://github.com/rust-random/rand |
| rayon v1.12.0 | MIT OR Apache-2.0 | https://github.com/rayon-rs/rayon |
| rayon-core v1.13.0 | MIT OR Apache-2.0 | https://github.com/rayon-rs/rayon |
| rustversion v1.0.23 (proc-macro) | MIT OR Apache-2.0 | https://github.com/dtolnay/rustversion |
| serde v1.0.230 | MIT OR Apache-2.0 | https://github.com/serde-rs/serde |
| serde_core v1.0.230 | MIT OR Apache-2.0 | https://github.com/serde-rs/serde |
| serde_derive v1.0.230 (proc-macro) | MIT OR Apache-2.0 | https://github.com/serde-rs/serde |
| sha1 v0.11.0 | MIT OR Apache-2.0 | https://github.com/RustCrypto/hashes |
| sha2 v0.10.9 | MIT OR Apache-2.0 | https://github.com/RustCrypto/hashes |
| sha2 v0.11.3 | MIT OR Apache-2.0 | https://github.com/RustCrypto/hashes |
| signal-crypto v0.1.0 (libsignal v0.109.2) | AGPL-3.0-only | https://github.com/signalapp/libsignal |
| signature v2.2.0 | Apache-2.0 OR MIT | https://github.com/RustCrypto/traits/tree/master/signature |
| slab v0.4.12 | MIT | https://github.com/tokio-rs/slab |
| snow v0.10.3 | Apache-2.0 OR MIT | https://github.com/mcginty/snow |
| sorted-vec v0.8.11 | Apache-2.0 | https://gitlab.com/spearman/sorted-vec |
| spqr v1.7.0 | AGPL-3.0-only | https://github.com/signalapp/SparsePostQuantumRatchet.git |
| subtle v2.6.1 | BSD-3-Clause | https://github.com/dalek-cryptography/subtle |
| syn v2.0.119 | MIT OR Apache-2.0 | https://github.com/dtolnay/syn |
| syn v3.0.10 | MIT OR Apache-2.0 | https://github.com/dtolnay/syn |
| thiserror v2.0.21 | MIT OR Apache-2.0 | https://github.com/dtolnay/thiserror |
| thiserror-impl v2.0.21 (proc-macro) | MIT OR Apache-2.0 | https://github.com/dtolnay/thiserror |
| toml_datetime v1.1.3+spec-1.1.0 | MIT OR Apache-2.0 | https://github.com/toml-rs/toml |
| toml_edit v0.25.21+spec-1.1.0 | MIT OR Apache-2.0 | https://github.com/toml-rs/toml |
| toml_parser v1.1.7+spec-1.1.0 | MIT OR Apache-2.0 | https://github.com/toml-rs/toml |
| typenum v1.20.1 | MIT OR Apache-2.0 | https://github.com/paholg/typenum |
| unicode-ident v1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 | https://github.com/dtolnay/unicode-ident |
| universal-hash v0.6.1 | MIT OR Apache-2.0 | https://github.com/RustCrypto/traits |
| uuid v1.29.3 | Apache-2.0 OR MIT | https://github.com/uuid-rs/uuid |
| wasm-bindgen v0.2.130 | MIT OR Apache-2.0 | https://github.com/wasm-bindgen/wasm-bindgen |
| wasm-bindgen-macro v0.2.130 (proc-macro) | MIT OR Apache-2.0 | https://github.com/wasm-bindgen/wasm-bindgen/tree/master/crates/macro |
| wasm-bindgen-macro-support v0.2.130 | MIT OR Apache-2.0 | https://github.com/wasm-bindgen/wasm-bindgen/tree/main/crates/macro-support |
| wasm-bindgen-shared v0.2.130 | MIT OR Apache-2.0 | https://github.com/wasm-bindgen/wasm-bindgen/tree/master/crates/shared |
| winnow v1.0.5 | MIT | https://github.com/winnow-rs/winnow |
| x25519-dalek v3.0.0 | BSD-3-Clause | https://github.com/dalek-cryptography/curve25519-dalek/tree/main/x25519-dalek |
| zerocopy v0.8.66 | BSD-2-Clause OR Apache-2.0 OR MIT | https://github.com/google/zerocopy |
| zerocopy-derive v0.8.66 (proc-macro) | BSD-2-Clause OR Apache-2.0 OR MIT | https://github.com/google/zerocopy |
| zeroize v1.9.2 | Apache-2.0 OR MIT | https://github.com/RustCrypto/utils |
| zeroize_derive v1.5.0 (proc-macro) | Apache-2.0 OR MIT | https://github.com/RustCrypto/utils |
