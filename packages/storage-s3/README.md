# @nextlyhq/storage-s3

Media storage on Amazon S3 and S3-compatible services, such as Cloudflare R2, for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

```bash
npm install --save-exact @nextlyhq/storage-s3@alpha
```

Keep it on the same version as your other Nextly packages. The AWS SDK comes with it.

## Usage

Add the plugin to `storage` in `nextly.config.ts`, and list the collections it stores:

```ts
import { defineConfig } from "nextly/config";
import { s3Storage } from "@nextlyhq/storage-s3";

export default defineConfig({
  storage: [
    s3Storage({
      bucket: process.env.S3_BUCKET!,
      region: process.env.S3_REGION!,
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
      collections: { media: true },
    }),
  ],
});
```

New uploads to the `media` collection now go to the bucket. One adapter covers every S3-compatible service. Cloudflare R2 needs its endpoint and a public URL:

```ts
s3Storage({
  bucket: process.env.R2_BUCKET!,
  region: "auto",
  accessKeyId: process.env.R2_ACCESS_KEY_ID!,
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  publicUrl: process.env.R2_PUBLIC_URL,
  collections: { media: true },
});
```

A server you run yourself usually needs path-style URLs too:

```ts
s3Storage({
  bucket: process.env.S3_BUCKET!,
  region: process.env.S3_REGION!,
  endpoint: process.env.S3_ENDPOINT!, // e.g. "https://s3.example.com"
  forcePathStyle: true,
  publicUrl: process.env.S3_PUBLIC_URL, // e.g. "https://s3.example.com/my-bucket"
  accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  collections: { media: true },
});
```

Each collection can take its own settings, such as a folder prefix, signed downloads or uploads straight from the browser:

```ts
s3Storage({
  bucket: "my-bucket",
  region: "us-east-1",
  collections: {
    media: true,
    "private-docs": {
      prefix: "private/",
      clientUploads: true,
      signedDownloads: true,
      signedUrlExpiresIn: 3600,
    },
  },
});
```

## Before you use it

- **You don't need it on your own machine.** With no storage plugin, Nextly stores uploads on local disk in `.nextly/uploads/`. That disk does not last on a serverless host, which is when this package is needed.
- **Set `publicUrl` for anything but Amazon S3.** Without it, file URLs point at Amazon S3. Use the bucket's path-style address (`{endpoint}/{bucket}`), the server's website endpoint, or a CDN in front of either.
- **Objects are uploaded `private` by default.** For a file's URL to load in a browser, the bucket must allow anonymous reads (a bucket policy granting `s3:GetObject`), or set `acl: "public-read"` where the bucket allows it. R2 ignores ACLs: set public access in its dashboard.
- **`clientUploads` sends the bytes straight to the bucket**, for uploads your own code makes through the upload-URL endpoint. Nextly checks the file's name, type and size before it signs the URL, and the URL binds the type, the exact size and `cacheControl`. Nextly never sees the bytes, so their content is not checked. SVGs always take the standard upload. A bucket CORS rule that lists its allowed headers must allow `content-type` and `cache-control`.
- **The admin's uploads take the standard upload**, through Nextly, with `clientUploads` or without. On a host that limits a request's body (Vercel: about 4.5 MB), the admin states that limit and refuses a larger file before sending it.
- **Switching storage moves nothing.** Files uploaded before stay where they were, and their stored URLs still point there.

## Documentation

- [Media and storage](https://nextlyhq.com/docs/guides/media-storage#s3-adapter): every option, DigitalOcean Spaces, Supabase Storage and choosing storage from environment variables
- [Private files](https://nextlyhq.com/docs/guides/private-files)
- [Media upload security](https://nextlyhq.com/docs/configuration/media-upload-security)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/storage-vercel-blob`](https://www.npmjs.com/package/@nextlyhq/storage-vercel-blob): media storage on Vercel Blob

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
