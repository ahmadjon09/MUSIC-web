# Static frontend entry point

The music website runs on Node alongside its API. This deployment publishes only a static redirect from the existing frontend hostname to the music app. There is no API or media proxy at this layer. The browser address changes to the app origin, allowing ordinary same-origin account cookies.

In the `client` root, set the build command to `npm run build:cf` and deploy with `npx wrangler deploy -c dist/server/wrangler.json`. `APP_ORIGIN` defaults to the deployed Space app and may be set to another HTTPS Node app origin. Builds with `WORKERS_CI=1` select this mode through `npm run build` as well.

Use `npm run check:cf` to validate the generated assets-only configuration. The static build has no JavaScript server entry point. Deploy the Space version containing the music frontend before publishing this redirect.
