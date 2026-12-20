# Development

Notes for working on spark.js. For the documentation of the library, see the [README](README.md) and the [API reference](API.md).

## Scripts

| Command                    | What it does                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| `npm run dev`              | Rebuilds the library on changes and serves the repository, opening the examples.                     |
| `npm run build`            | Builds the library into `dist`.                                                                      |
| `npm test`                 | Runs the browser tests, see [Tests](#tests).                                                         |
| `npm run lint`             | Runs ESLint. `npm run lint:fix` fixes what it can.                                                   |
| `npm run format`           | Formats `src` with Prettier.                                                                         |
| `npm run validate-shaders` | Validates the WGSL shaders with `tint`, which has to be in the `PATH` (it is part of Dawn).          |
| `npm run analyze-bundle`   | Measures the tree-shaken size of the library for different usage scenarios.                          |
| `npm run thumbnails`       | Regenerates the thumbnails of the examples, see [Example thumbnails](#example-thumbnails).           |
| `npm run build:examples`   | Builds the examples for GitHub Pages. `build:examples:local` builds them to be served from the root. |

`npm publish` runs `validate-shaders` and `build` first (`prepublishOnly`).

## Shaders

The shaders are in `src/shaders`:

- `spark_<codec>.wgsl` and `.glsl` are the encoders. They are proprietary: their sources and the scripts that generate them are not public, and their use is covered by the [spark.js EULA](https://ludicon.com/sparkjs/eula.html). They are not edited in this repository.
- `utils.wgsl` and `mipmap.glsl` are written by hand. `utils.wgsl` has the mipmap, resize and flip shaders of `Spark`, and `mipmap.glsl` the mipmap shader of `SparkGL`, which are expected to produce the same results.
- `wgsl-shaders.js` and `glsl-shaders.js` list the shaders as lazy imports, which lets bundlers drop the ones that an application does not use. A new shader has to be added to the list, and the code has to load it by name.

When changing a mipmap filter, change it in both `utils.wgsl` and `mipmap.glsl`, and test both backends.

## Tests

Tests run in headless Chromium, since the encoders need a real WebGL2/WebGPU context. Chromium is downloaded once with Playwright:

```bash
npx playwright install chromium
npm test
```

To debug a test in a regular browser, run `npm run serve` and open `http://localhost:5173/tests/harness.html`.

Each test file has to be imported in `tests/harness.html`. They use the helpers in `tests/harness.js` (`test`, `assert`, `skip` and functions to make test images), and `tests/gl-tracker.js` wraps a WebGL context to count the resources that were created and not deleted. Tests that need WebGPU or a GL extension that is not available call `skip()`.

The tests use the installed Chrome when there is one, since its headless mode uses the real GPU. The Chromium that Playwright downloads falls back to SwiftShader, whose emulated compressed formats are not reliable at mip levels above 0. Set `SPARK_TEST_BROWSER=bundled` to force the bundled Chromium, for example in CI.

## Adding an example

Examples are in `examples/`. A new example has to be:

1. Listed in `examples/index.html`, with a description and links to the page and its source.
2. Added to the `input` list of `vite.config.examples.js`, so that it is included in the build.
3. Captured with `npm run thumbnails`, see below. The script reports the examples that are not listed in the index.

WebGPU and WebGL variants of an example share a card, and the name of the WebGL one ends in `-gl`. Use `three-` as the prefix of the examples that use three.js.

## Example thumbnails

The thumbnails of the example index (`examples/thumbnails/*.webp`) are generated with a script, and are committed to the repository. The deploy workflow does not generate them because it runs in the cloud where GPU is not available. Run it after adding an example or changing how one looks:

```bash
npm run thumbnails
```

The script reads the examples from the links in `examples/index.html`, so new examples have to be listed there (it reports the ones that are missing). It opens each one in your installed Chrome, which uses the real GPU, and writes the thumbnail. Use `-- --only basic,video` to capture just some of them.

It also detects broken examples: it fails if an example throws, logs a console error, fails to load a resource, or renders a blank image. A thumbnail is not replaced when its example reports a problem. The WebGPU and WebGL variants of an example are expected to look the same, and the script prints how much they differ (`animated` examples are not compared). The index shows only the WebGPU thumbnail, but both are committed, so review the diff of the images before committing them.

Attributes on the links of `examples/index.html` control the capture:

- `data-capture-delay="ms"` waits longer before the capture.
- `data-capture="skip"` skips the example.
- `data-capture-animated` excludes the example from the comparison of its variants.
- `data-capture-requires="VITE_X"` skips the example, with a warning, unless that variable is set.
- `data-capture-interact="ms"` orbits and zooms the camera with the mouse for that long, after the screenshot, for examples that stream resources.

### Leaked textures

The script also checks that the examples do not leak textures. It tracks the WebGL and WebGPU textures that *Spark* creates by injecting `scripts/texture-tracker.js` into every page and calling `window.sparkTeardown` after the capture. That function has to release everything that the example created: dispose the three.js textures, materials and renderer, and dispose the *Spark* instance. The script reports any texture that has not been destroyed and the place where it was created.

Textures that three.js creates for itself, like the default textures of its WebGL renderer, are not counted. When you add an example that creates textures, define `window.sparkTeardown` in it, like the three.js examples do.

### The 3D tiles example

The 3D tiles example needs a [Cesium Ion](https://ion.cesium.com/) access token in `VITE_ION_KEY`, set in a `.env` file at the root of the repository. Without it the script skips the example with a warning.

Ion tokens can be restricted to a list of allowed URLs, and the check includes the port. The script serves the examples from a temporary server on a random port, which the token does not allow, so the example fails with a `403` from `api.cesium.com` even though it works in the browser. To capture it, run the script against the dev server, which uses an origin that the token accepts:

```bash
npm run dev
# In another terminal:
npm run thumbnails -- --url http://localhost:5173/examples
```

The URLs in the log are stripped of their query, so that tokens do not end up in logs.

## Changelog

User visible changes are added to the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md), with the number of the pull request.

## Releasing

Versions are tagged `vX.Y.Z`. While the major version is 0, a release with breaking changes bumps the minor version, and the rest bump the patch version.

1. **Check `main`.** It has to be up to date, with a clean working tree, and these have to pass:

   ```bash
   npm run lint
   npm test
   npm run validate-shaders
   npm run build
   ```

2. **Update the changelog**, in a commit that is pushed to `main` (directly or with a pull request) before the next step: rename `Unreleased` to the new version and its date, add a new empty `Unreleased` section above it, and update the links at the bottom of the file.

3. **Bump the version.** `npm version` requires a clean working tree. It updates `package.json` and `package-lock.json`, and creates a commit named after the version and the tag:

   ```bash
   npm version patch   # or minor, or major
   ```

4. **Check the contents of the package.** It should have `dist`, `src/three.js`, `src/three.d.ts`, `src/three-gltf.js`, `src/three-gltf.d.ts`, `src/index.d.ts`, the README, the CHANGELOG and the LICENSE:

   ```bash
   npm pack --dry-run
   ```

5. **Push the commit and the tag:**

   ```bash
   git push
   git push --tags
   ```

6. **Wait for the `Publish to npm` workflow.** Pushing the tag starts `.github/workflows/publish.yml`, which checks that the tag matches the version of `package.json`, lints, builds, publishes the package to npm, and creates the release on GitHub with the section of the changelog as its description. If the workflow fails before it publishes, fix the problem on `main`, then move the tag to the fixed commit with `git tag -d vX.Y.Z`, `git push --delete origin vX.Y.Z`, `git tag vX.Y.Z` and `git push --tags`. Follow the progress in the Actions tab of the repository, and check at the end that the new version is on npm and that the release was created.

The workflow does not run the browser tests, which need a GPU, or `validate-shaders`, which needs `tint`, so step 1 is not optional.

### Publishing to npm

The workflow publishes with npm [trusted publishing](https://docs.npmjs.com/trusted-publishers/): there is no token or password, npm accepts the identity of the workflow, and the package gets provenance. It has to be set up once, in the settings of `@ludicon/spark.js` on npmjs.com, by adding a trusted publisher with the GitHub repository and the workflow file name `publish.yml`. The workflow needs npm 11.5.1 or newer, which comes with Node 24.

If the workflow cannot be used, the package can be published by hand from `main`, at the tag. This asks for a one-time password if the account has two-factor authentication. `prepublishOnly` validates the shaders and builds the library first, and `publishConfig` in `package.json` makes the scoped package public:

```bash
npm login
npm publish
```

### Prereleases

A version with a suffix, like `0.2.0-rc.1`, is published to the `next` tag of npm and is marked as a prerelease on GitHub. `latest`, the tag that `npm install @ludicon/spark.js` uses, does not change, so users only get a prerelease if they ask for it with `npm install @ludicon/spark.js@next`, or for the exact version. The workflow does this when the tag has a suffix, and the release notes are generated by GitHub, since the changelog has no section for it:

```bash
npm version 0.2.0-rc.1
git push
git push --tags
```

When the final version is released, it is published to `latest` like any other. Move `latest` by hand only to roll back a bad release, with `npm dist-tag add @ludicon/spark.js@<version> latest`.

Pushing to `main` deploys the examples, see below.

## Deploying the examples

The workflow `.github/workflows/deploy-examples.yml` builds the library and the examples and publishes them to GitHub Pages on every push to `main`. The Cesium Ion token of the 3D tiles example comes from the `VITE_ION_KEY` secret of the repository. The thumbnails are not generated by the workflow, they are the committed ones.
