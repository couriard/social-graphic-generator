# Social Graphic Generator

Make on-brand social graphics in the browser. Stack up layers, change the words
and pictures, and export at the right size for each platform.

![Editing a deal card, swapping layouts and opening the brand library](docs/demo.gif)

The brand in these pictures, Fernway, is a made-up plant shop.

## Why I Made It

Social teams need the same kind of graphic again and again: new numbers, same
brand. This keeps the brand fixed (colours, logos, layouts) and leaves only the
parts that change open to edit. I designed it and directed Claude Code to build
it.

## What It Does

- **Layers** for colour, images, video, text, HTML, effects, stickers and audio
- **Brands** kept in their own folder, so one app can serve many brands
- **Preset sizes** for YouTube, Instagram, X, TikTok, LinkedIn, Facebook and Pinterest
- **Export** as PNG or JPEG, or as GIF, WebM or MP4 when there is a video layer
- **AI cards**: describe a card in words and Claude builds it (optional, see below)

An exported graphic:

![A spring sale graphic with four plant deals](docs/example-export.png)

## Run It

You need Python 3 and a recent Chromium browser. There is nothing to install or build.

```bash
python3 dev-server-nocache.py
```

Then open <http://localhost:4321>. Opening `index.html` straight from the folder
won't work, because browsers block the app's modules that way.

## Optional Extras

**AI cards.** Pick one in Settings:

- *Local Claude*: with the `claude` command line tool installed, run
  `node proxy.js` and paste the token it prints into Settings. The proxy only
  answers this app on your own computer.
- *Claude API*: paste your own API key. It stays in your browser's storage and
  is sent only to Anthropic.

**Stock video and music.** Free keys from [Pexels](https://www.pexels.com/api/),
[Pixabay](https://pixabay.com/api/docs/) and
[Jamendo](https://devportal.jamendo.com/) turn on search. These are kept in your
browser too.

## Add Your Own Brand

Copy `brands/fernway`, change its `brand.json`, and add the folder name to
`brands/index.json`. [brands/SCHEMA.md](brands/SCHEMA.md) explains every field.

## How It Is Built

Plain HTML, CSS and JavaScript modules, with no framework and no build step.
Your work is saved in the browser. Nothing is uploaded unless you use one of the
optional extras above. Fonts load from Google Fonts.

## Good to Know

This is a working prototype, not a finished product. The deal cards are laid out
for the YouTube thumbnail size, so other sizes need the layers rearranged.

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE). You can use, change and share this for free, but you can't sell it or use it to make money. Want to use it commercially? Get in touch through GitHub.

The bundled libraries keep their own licences, listed
in [vendor/LICENSES.md](vendor/LICENSES.md).
