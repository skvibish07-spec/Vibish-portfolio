# Ringset starter, version 1

An editable copy of the demo's complete source, as an optional alternative to building from `prompt.md`. Using this is not a prompt-only build. It is the finished site, which you run and edit.

It is a static site with no build step and no npm packages. Serve the folder with any static server and open it in a browser:

```sh
npx serve .            # or: python -m http.server 8000
```

Opening `index.html` straight from the disk does not work: browsers block modules on `file://`.

Everything on the page is made up. Before publishing, replace the name, copy, agent names, commands and `.example` links, and remove the `noindex` tag in `index.html`. Where things live:

| What | File |
|---|---|
| Structure and copy | `index.html` |
| Words painted inside the 3D scenes | `js/scene-words.js` |
| Layout, type, colours | `site.css` |
| Chapters, scroll pacing, tabs, copy buttons | `js/page.js` |
| Scenes, torch, palette | `js/world.js` |
| Engine | `vendor/stage/` |

Licences and provenance are in `licenses/`.
