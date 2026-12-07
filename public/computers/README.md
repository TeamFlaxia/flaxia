# Flaxia Computers image

`debian.erofs` is unkernel's stock Debian 13 aarch64 image, built by
`packages/flaxia-computers/image/build.sh`. It is not committed (it is a large
read-only image), so this directory is empty in a checkout.

```sh
npm run build:computers-image
```

The `/computers` route expects the image at `/computers/debian.erofs`.
In production that URL is served from R2 by
`src/routes/computers/debian.erofs/+server.ts`: Cloudflare Pages rejects files
over 25 MiB, so the image cannot ship as a static asset. Upload the built image
once (and again whenever it is rebuilt):

```sh
npx wrangler r2 object put flaxia-content/computers/debian.erofs \
  --file public/computers/debian.erofs \
  --content-type application/octet-stream
```
