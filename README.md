# Photo to 3D

A web app that turns photos of an object into a 3D model you can turn with your
finger. Everything is calculated on the phone; photos are never uploaded.

## Put it on your phone

1. On GitHub open **Settings → Pages**.
2. Under *Build and deployment* choose **Deploy from a branch**, pick
   the branch `main` and the folder `/ (root)`, then **Save**.
3. After a minute or two the page shows an address. Open it on your phone.
4. Tap **Install app**. On an iPhone, use Safari: Share symbol → *Add to Home
   Screen*. The app then has its own icon and works without internet.

## Share

- **Share app** sends the link, so others can install it too.
- **Share or save 3D file** passes on a model (`.glb`). Others can view it with
  **Open 3D file** in this app, or in other 3D programs.

The app itself is then public, your photos are not. For a private repository,
GitHub Pages needs a paid GitHub plan.

## Take the photos

The phone stays still and the object turns, standing on a round plate:

1. Plain background in a colour that differs from the object, bright even light.
2. Lean the phone so it cannot move, about level with the object.
3. Tap **Use camera**. The first photo is the scene *without* the object.
4. Add the object, then photograph it in equal steps through one full turn,
   counter-clockwise seen from above.
5. Check that the outlines are clean, then tap **Make 3D model**.

**Try an example** shows the whole process without a camera.

## Limits

- The shape comes from outlines ("visual hull"), so hollows such as the inside of
  a cup are filled in.
- Glass, mirrors and objects in the background's colour do not work well.
- The model has the right proportions but no real-world size.

## For developers

Plain JavaScript without a build step. Serve the folder with any web server, e.g.
`python3 -m http.server`. The camera needs HTTPS or `localhost`.

| File | Purpose |
| --- | --- |
| `js/app.js` | User interface, camera, photo import |
| `js/segment.js` | Finds the object's outline in a photo |
| `js/geometry.js` | Camera and turntable model |
| `js/carve.js` | Carves the shape, builds and colours the mesh |
| `js/viewer.js`, `js/glb.js` | 3D view and `.glb` export |
| `js/install.js`, `sw.js`, `manifest.webmanifest` | Installing, sharing, offline use |
| `js/demo.js` | Draws the example photos |

Test (needs Playwright with Chromium): `node test/e2e.mjs`

[three.js](https://threejs.org) is included in `vendor/` under the MIT licence.
