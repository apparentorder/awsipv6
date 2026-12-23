# Blood SQLite B-tree reader

Freestanding `wasm32-unknown-unknown` SQLite 3 B-tree reader for the
endpoints matrix page. Zero host imports; reads unmodified `endpoints.sqlite`.

## Compiler

Built with `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)`.

## Prebuilt artifact

Committed at `web/misc/static/endpoints-matrix/assets/blood_sqlite.wasm`
(16,999 bytes, SHA-256 `cc6539743aac90ec84ab68c213c1d8a724a8d6b823cfcefc6cf30b5c57dce38d`)
so CI/deploy does not need the Blood compiler.

## Rebuild

```sh
blood build sqlreader.root -o blood_sqlite.wasm --cdylib --opt z --target wasm32-unknown-unknown
```

Copy the output to `web/misc/static/endpoints-matrix/assets/blood_sqlite.wasm`.
