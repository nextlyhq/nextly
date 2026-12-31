# @nextlyhq/storage-vercel-blob

Media storage on [Vercel Blob](https://vercel.com/docs/storage/vercel-blob) for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

```bash
npm install --save-exact @nextlyhq/storage-vercel-blob@alpha
```

Keep it on the same version as your other Nextly packages. The `@vercel/blob` SDK comes with it.

## Usage

Add the plugin to `storage` in `nextly.config.ts`, and list the collections it stores:

```ts
import { defineConfig } from "nextly/config";
import { vercelBlobStorage } from "@nextlyhq/storage-vercel-blob";

export default defineConfig({
  storage: [
    vercelBlobStorage({
      token: process.env.BLOB_READ_WRITE_TOKEN!,
      collections: { media: true },
    }),
  ],
});
```

New uploads to the `media` collection now go to the Blob store. On Vercel, a store connected to the project needs no token. Leave `token` out and the adapter reads `BLOB_READ_WRITE_TOKEN`, or the `BLOB_STORE_ID` Vercel sets with the deployment's short-lived identity token.

## Before you use it

- **You don't need it on your own machine.** With no storage plugin, Nextly stores uploads on local disk in `.nextly/uploads/`. That disk does not last on Vercel, which is when this package is needed.
- **The store is public.** Every file in it is served by its URL. Private files need a second, private store: another `vercelBlobStorage({ access: "private" })` entry.
- **No uploads straight from the browser.** Vercel Blob can't sign an upload bound to a checked type and size, so `clientUploads` is refused and every file takes Nextly's standard, checked upload. That upload is held to Vercel's request-body limit of about 4.5 MB: the admin states it and refuses a larger file before sending it. For larger files from your own code, use `@nextlyhq/storage-s3` with `clientUploads`; the admin's own uploads take the standard upload with either package.
- **Files are cached for a year** by default. Change it with `cacheControlMaxAge`, in seconds.
- **Switching storage moves nothing.** Files uploaded before stay where they were, and their stored URLs still point there.

## Documentation

- [Media and storage](https://nextlyhq.com/docs/guides/media-storage#vercel-blob-adapter): options, and choosing storage from environment variables
- [Private files](https://nextlyhq.com/docs/guides/private-files): the private Blob store

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/storage-s3`](https://www.npmjs.com/package/@nextlyhq/storage-s3): media storage on S3 and S3-compatible services

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
