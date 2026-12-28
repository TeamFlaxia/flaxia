# Flaxia Theia Alpine image

`alpine.erofs` is built locally and uploaded to the `flaxia-content` R2 bucket;
it is not committed. Build it with `npm run build:theia-image`, then upload:

```sh
npx wrangler r2 object put flaxia-content/theia/alpine.erofs --remote \
  --file public/theia/alpine.erofs --content-type application/octet-stream
```

`/theia/alpine.erofs` serves the image with Range support.
