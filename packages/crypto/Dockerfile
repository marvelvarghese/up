# The build image for the Up crypto core (packages/crypto).
#
# Everything that decides the bytes of pkg/up_crypto_bg.wasm is pinned here or
# in rust/Cargo.toml + rust/Cargo.lock: the Rust toolchain (the image tag and
# its digest), wasm-bindgen's CLI (which must equal the wasm-bindgen crate
# version in Cargo.lock), binaryen's wasm-opt (by release and sha256), and the
# libsignal tag (Cargo.toml). CI builds this image on a clean runner and
# compares the module it produces with the committed one
# (.github/workflows/crypto.yml).
#
# Run it through scripts/build-in-docker.sh, which builds and runs this image
# as linux/amd64 on every host: the module's bytes depend on the machine rustc
# runs on, and linux/amd64 is the canonical one.
#
#   packages/crypto/scripts/build-in-docker.sh
FROM rust:1.98.1@sha256:a8a5f0a1e5fe7dfe1d352591e4a1c7dd2c08fd70475cae872cf3458ba0df0546

ARG WASM_BINDGEN_VERSION=0.2.130
ARG BINARYEN_VERSION=version_134.a
ARG BINARYEN_SHA256_AMD64=1d36402f83ccef82f7d53ed5cc4a1f55b73b4e9e141e469397cdcdc33d46f6dd
ARG BINARYEN_SHA256_ARM64=9dee1c7735f4aaff2a18bd62b6087147f49dff66e709de436ffa7560a208c4df

# protoc: libsignal-protocol's build script compiles its .proto files.
RUN rustup target add wasm32-unknown-unknown \
 && apt-get -qq update \
 && apt-get -qq install -y --no-install-recommends protobuf-compiler \
 && rm -rf /var/lib/apt/lists/*

RUN cargo install --locked wasm-bindgen-cli --version "${WASM_BINDGEN_VERSION}" \
 && rm -rf /usr/local/cargo/registry

RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) arch=x86_64;  sum="${BINARYEN_SHA256_AMD64}" ;; \
      arm64) arch=aarch64; sum="${BINARYEN_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture" >&2; exit 1 ;; \
    esac; \
    file="binaryen-${BINARYEN_VERSION}-${arch}-linux.tar.gz"; \
    curl -fsSL -o "/tmp/${file}" "https://github.com/WebAssembly/binaryen/releases/download/${BINARYEN_VERSION}/${file}"; \
    echo "${sum}  /tmp/${file}" | sha256sum -c -; \
    tar -xzf "/tmp/${file}" -C /opt; \
    ln -s "/opt/binaryen-${BINARYEN_VERSION}/bin/wasm-opt" /usr/local/bin/wasm-opt; \
    rm "/tmp/${file}"; \
    wasm-opt --version

# The crate is mounted at /src and built into /target, the same two paths on
# every machine, so no path that reaches the binary differs between builds.
ENV CARGO_TARGET_DIR=/target
WORKDIR /src
CMD ["bash", "/src/scripts/build-wasm.sh"]
