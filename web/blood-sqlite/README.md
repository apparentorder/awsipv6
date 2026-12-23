# Blood SQLite B-tree reader

Freestanding `wasm32-unknown-unknown` SQLite 3 B-tree reader for the
endpoints matrix page. Zero host imports; reads unmodified `endpoints.sqlite`.

## Compiler

Built with `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)`.

## Rebuild

```sh
blood build sqlreader.sqlreader_root -o blood_sqlite.wasm --cdylib --opt z --target wasm32-unknown-unknown
```

Copy the output to `web/misc/static/endpoints-matrix/assets/blood_sqlite.wasm`.

The prebuilt `blood_sqlite.wasm` is committed under that static assets path so
CI/deploy does not need the Blood compiler.
