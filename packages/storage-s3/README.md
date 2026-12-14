# @nextlyhq/storage-s3

Amazon S3 and S3-compatible services (Cloudflare R2, DigitalOcean Spaces, Supabase Storage, self-hosted servers) storage adapter for Nextly.

<p align="center">
  <a href="https://www.npmjs.com/package/@nextlyhq/storage-s3"><img alt="npm" src="https://img.shields.io/npm/v/@nextlyhq/storage-s3?style=flat-square&label=npm&color=cb3837" /></a>
  <a href="https://github.com/nextlyhq/nextly/blob/main/LICENSE.md"><img alt="License" src="https://img.shields.io/github/license/nextlyhq/nextly?style=flat-square&color=blue" /></a>
  <a href="https://nextlyhq.com/docs"><img alt="Status" src="https://img.shields.io/badge/status-alpha-orange?style=flat-square" /></a>
</p>

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## What it is

Stores Nextly media uploads on Amazon S3 or an S3-compatible object store. Cloudflare R2, DigitalOcean Spaces, Supabase Storage and self-hosted S3-compatible servers all work via the same adapter; you do not need separate packages.

> **You do not need this for development.** Nextly's default storage is local disk under `./public/uploads/`. Install this when you are ready to move uploads to a cloud object store, typically for production deployments.

## Installation

```bash
pnpm add @nextlyhq/storage-s3
```

## Quick usage

Register the storage adapter in `nextly.config.ts`:

```ts
import { defineConfig } from "nextly/config";
import { s3Storage } from "@nextlyhq/storage-s3";

export default defineConfig({
  storage: [
    s3Storage({
      bucket: process.env.S3_BUCKET!,
      region: process.env.AWS_REGION!,
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
      collections: { media: true },
    }),
  ],
});
```

## Required environment variables

| Variable                | Required?                   | Default | Notes                         |
| ----------------------- | --------------------------- | ------- | ----------------------------- |
| `S3_BUCKET`             | yes                         | (none)  |                               |
| `AWS_REGION`            | yes for AWS                 | (none)  | Use `auto` for Cloudflare R2. |
| `AWS_ACCESS_KEY_ID`     | yes (if not using IAM role) | (none)  |                               |
| `AWS_SECRET_ACCESS_KEY` | yes (if not using IAM role) | (none)  |                               |

You can also pass these explicitly to `s3Storage(...)` instead of using env vars.

## Cloudflare R2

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

## Self-hosted S3-compatible servers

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

Set `publicUrl` to the address files are served from: the bucket's path-style address (`{endpoint}/{bucket}`), the server's website endpoint, or a CDN in front of either. Without it, file URLs point at Amazon S3. For the bucket's own address to load in a browser, the bucket must allow anonymous reads (a bucket policy granting `s3:GetObject`); a server without bucket policies serves public files through its website endpoint instead.

## Per-collection configuration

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

With `clientUploads`, the browser asks for a pre-signed URL with the file's name, type and exact size. Nextly checks them first (name, extension, type allowlist, size; never an SVG), and the URL binds the type and the exact size, so S3 refuses any other file. It binds the configured `cacheControl` too, so a direct upload is cached as a server upload is: send every header in the response's `headers`, as it is (a bucket CORS rule that lists its allowed headers must allow `content-type` and `cache-control`). The bytes themselves don't pass through Nextly, so their content is not checked.

## Main exports

- `s3Storage`: plugin factory for `defineConfig.storage`
- `S3StorageAdapter`: the adapter class (advanced)
- Type exports: `S3StorageConfig`, `S3CollectionConfig`

## Compatibility

| Tool     | Version                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| Node.js  | `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0`                                                                           |
| `nextly` | 0.0.x                                                                                                            |
| Stores   | Amazon S3 and S3-compatible services (Cloudflare R2, DigitalOcean Spaces, Supabase Storage, self-hosted servers) |

## Documentation

- [**Media and storage docs**](https://nextlyhq.com/docs/guides/media-storage)

## Related packages

- [`@nextlyhq/storage-vercel-blob`](../storage-vercel-blob)
- [`@nextlyhq/storage-uploadthing`](../storage-uploadthing)

## License

[MIT](../../LICENSE.md)
