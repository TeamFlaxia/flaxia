# Flaxia Computers image

`debian.erofs` is unkernel's stock Debian 13 aarch64 image, built by
`packages/flaxia-computers/image/build.sh`. It is not committed (it is a large
read-only image), so this directory is empty in a checkout.

```sh
npm run build:computers-image
```

The `/computers` route expects the image at `/computers/debian.erofs`.
