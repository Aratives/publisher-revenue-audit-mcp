# Diagnostic report font

DejaVu Sans 2.37, unmodified, from the project's official release.

- Font release: https://github.com/dejavu-fonts/dejavu-fonts/releases/download/version_2_37/dejavu-sans-ttf-2.37.zip
- Primary download page and checksum: https://dejavu-fonts.github.io/Download.html
- Download archive SHA-256: `5c6e497a2f36552cb5ffb112c413a6af39c0f3c47653662b90b4fa6499822fd7`.
- License: Bitstream Vera license with DejaVu changes in the public domain; the complete upstream notices are in `LICENSE`.
- `DejaVuSans.codepoints.json` records the font character set, generated with PDFKit's Fontkit dependency. Rendering fails explicitly for characters absent from the font instead of silently dropping evidence.

The runtime asset copier includes these files in the server image. PDFKit embeds only glyphs used in a report. No font or other external asset is fetched while rendering.
