---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

A form whose spam check (Turnstile or reCAPTCHA) can't finish no longer holds the visitor's send without a word. Before, the send could wait forever with nothing on screen if the provider's script was blocked or failed to load, the check erred, or reCAPTCHA couldn't make a token. Now nothing is sent, and the form shows a message, announced once, saying the check couldn't finish and nothing was sent, with a **Try again** button. The button loads the script again or runs the check again, and takes focus only after the visitor pressed Send. A send that waits 20 seconds with no token says so too, and an expired Turnstile token is replaced on its own. The words are `botCheckFailed` and `botCheckRetry` in Visitor words, shipped in every language the plugin ships. A failed or missing token that reaches the server is still kept as reviewable spam and answered as sent.
