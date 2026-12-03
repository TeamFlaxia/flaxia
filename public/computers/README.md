# Flaxia Computers image

`flaxia-computers.erofs` is built from the pinned NextraOS source by
`packages/flaxia-computers/image/build.sh`. It is not committed (it is a large
read-only aarch64 Debian image), so this directory is empty in a checkout.

```sh
npm run build:computers-image
```

The `/computers` route expects the image at `/computers/flaxia-computers.erofs`.
