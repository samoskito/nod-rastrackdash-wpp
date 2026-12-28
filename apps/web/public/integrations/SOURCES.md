# Integration logos — sources and usage

Logos shown on the Integrations hub cards (`/integrations`). Use is nominative:
each logo only identifies the platform the customer is connecting. Follow each
owner's guidelines — no recoloring, cropping, stretching or effects. Files were
sourced on 2026-10-14 (distribution to students approved by the maintainer on
2026-10-15), validated (magic bytes, < 200 KB) and, for SVG, sanitized (no
scripts, event handlers, foreignObject, external references or `@import`;
`viewBox` kept). The card puts dark-ink logos on a neutral light tile
(`logoSurface: "light"` in `hub/integration-registry.ts`) instead of recoloring
them.

To swap a file, keep the same name (or update `logoAssets` in the registry).
If a file is missing or fails to load, the hub shows the platform's initials
instead of a broken image.

| File | Source (official) | Notes |
| --- | --- | --- |
| `umbler.svg` | https://assets.umbler.com/site/shared/umblertalk.svg (Umbler Talk logo used on umbler.com) | Dark ink, shown on light tile. |
| `gupshup.svg` | https://gs-upload.gupshup.io/revamp/assets/v3/images/new-home-page/new-logo-gupshup.svg (gupshup.io header) | Guidelines: https://www.gupshup.io/resources/wp-content/uploads/2022/03/Gupshup-Brand-Guidelines-2022.pdf. Dark text, light tile. |
| `waha.png` | https://raw.githubusercontent.com/devlikeapro/waha/core/logo.png (logo in the root of the open-source repository https://github.com/devlikeapro/waha, 150x150 RGBA, 7.9 KB) | Project's own logo, repository under Apache-2.0 (https://raw.githubusercontent.com/devlikeapro/waha/core/LICENSE). The license does not grant trademark rights: nominative use only, unmodified, on a light tile. Contains the WhatsApp glyph (WhatsApp brand rules apply). |
| `payt.svg` | Logo markup of the `PaytLogo` component on https://payt.com.br (site bundle `assets/BzoOw8z8.js`), wrapped as a standalone SVG (`viewBox 0 0 48 39`), colors unchanged. Same file as the SaaS reference (copied 2026-10-15) | Colored artwork, shown on the dark card. No public brand kit found. |
| `pipedrive.svg` | Header logo (inline SVG, `aria-label="Pipedrive"`) on https://www.pipedrive.com | The inline markup has no color of its own (the site paints it via CSS); stored as the monochrome white version, shown on the dark tile. Official kit is on request: https://www.pipedrive.com/en/newsroom/press-kit — confirm there. |
| `unnichat.png` | https://unnichat.com.br/favicon.png (official app symbol, 1046x1046, 8-bit PNG). Same file as the SaaS reference (copied 2026-10-15) | Symbol only (no wordmark found as a file), shown on a light tile. No public brand kit found. |
| `braip.png` | https://ev.braip.com/img/logo-collor.png (official app symbol on the Braip login page, 458x458), downloaded 2026-10-15. Same file as the SaaS reference (copied 2026-10-27) | Symbol only (wordmark not served as a standalone file). The light rounded container of the app icon was removed (glyph kept, same color, transparent background) so it reads on the dark tile. No public brand kit found. |
| `kommo.png` | https://www.kommo.com/static/images/pages/support/kommo-logo.png (1200x256) | Dark ink, light tile. No public brand kit found. |
| `gohighlevel.svg` | https://assets.cdn.filesafe.space/knES3eSWYIsc5YSZ3YLl/media/6a3d48e8e4daecfbb47f2a0b.svg (gohighlevel.com header, "HighLevel"). Same file as the SaaS reference (copied 2026-11-17) | White version, approved for dark backgrounds per https://marketing.gohighlevel.com/brandkit. Shown on the dark tile. |

## Plain wordmark fallbacks (official file not used)

| File | Reason |
| --- | --- |
| `datacrazy.svg` | datacrazy.io only serves a 175x59 WebP logo (below 256 px, not SVG/PNG). |
| `roichat.svg` | ROI Chat (WhatsApp API Oficial, Fase 6.8); plain wordmark placeholder, same file as the SaaS reference (copied 2026-10-27). PENDENTE: get the official ROI Chat logo and its usage permission and swap the file, keeping the name. |
| `meta.svg` | (also the WhatsApp Cloud API card) Meta's brand resource center requires accepting its terms and Brand Review approval before use — the account owner must do this. |
| `uazapi.svg` | No official logo file could be retrieved with a verifiable source (docs.uazapi.com was not reachable when this was prepared); neutral wordmark until the owner provides the file. |
| `nod-api.svg`, `zapi.svg` | "Em breve" cards; no public logo kit found; neutral wordmarks. |
| `yampi.svg` | Fase 6.7: same neutral wordmark placeholder as the SaaS (copied 2026-10-27); no official Yampi artwork with usage terms collected yet. PENDENTE: get the official Yampi logo and its usage permission and swap the file, keeping the name. |
| `xmax.svg` | XMAX CRM (conversões pelas etapas da oportunidade, 2026-11-26); plain wordmark placeholder, no official XMAX artwork with usage terms collected yet. PENDENTE: get the official XMAX logo and its usage permission and swap the file, keeping the name. |
| `kinbox.svg` | Kinbox (CRM de atendimento no WhatsApp; automação -> conversão, uma URL por regra); neutral wordmark placeholder. PENDENTE: get the official Kinbox logo and its usage permission and swap the file, keeping the name. |
| `stevo.svg` | Stevo (WhatsApp não oficial); plain wordmark placeholder, same file as the SaaS reference. PENDENTE: get the official Stevo logo and its usage permission and swap the file, keeping the name. |

Providers that arrive in later updates add their own logo file and a row here.
