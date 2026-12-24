Every refusal the REST request handler answers itself is now the one error envelope, `{ error: { code, message, requestId } }`, sent as `application/problem+json` with the request id in the body as well as the `x-request-id` header. Several answers used to be a bare string or lacked the request id:

- A path no route answers is now **404 `NOT_FOUND`**. It was 400 with the string "Invalid REST route format…".

- A request body that is not JSON is **400 `INVALID_INPUT`**, in the envelope.

- DELETE or PUT on `/api/general-settings` is **405 `METHOD_NOT_ALLOWED`**, with an `Allow: GET, PATCH` header.

- An unknown `/api/auth/...` path keeps its 404 `NOT_FOUND`, and gains the request id and the problem+json content type.

- Saving the admin sidebar groups no longer answers a failure with the raw error message. It answers 400 for a body that is not JSON, 503 `SERVICE_UNAVAILABLE` when the settings service is missing, and a generic 500 `INTERNAL_ERROR` otherwise, with the detail in the server log.

A client that read `error` as a string, matched the text "Invalid REST route format", or branched on a 400 for an unknown path reads `error.code` and `error.message` instead, and expects 404.
