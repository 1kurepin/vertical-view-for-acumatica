# Vertical View for Acumatica

Vertical View is an independent Chrome extension for reading and comparing records in wide Acumatica Modern UI tables. It turns fields into rows and gives each selected record its own column, so related values stay in sight as you compare them.

## Compare sales order lines

On a sales order, select the lines you want to compare and open **Vertical View**. Turn on **Differences only** to keep fields that vary, such as quantity and unit price. Choose **Table View** to return to the corresponding cell in the original table.

![Chrome Web Store screenshot showing three sales order lines with Differences only enabled.](docs/images/sales-order-lines.png)

*Screenshot from the Chrome Web Store listing.*

## Install

Install [Vertical View for Acumatica from the Chrome Web Store](https://chromewebstore.google.com/detail/vertical-view-for-acumati/eeinoaddmopbobdbmcembffboilkidfk).

To load it unpacked in Chrome 123 or later:

1. Download and extract the ZIP from [GitHub Releases](https://github.com/1kurepin/vertical-view-for-acumatica/releases/latest), or clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the folder containing `manifest.json`. In a source checkout, use `extension/`.
4. Open a supported Acumatica Modern UI table. For a table that is already open, reload the page.

The extension compares up to 12 records already loaded in the table. Chrome requests HTTP and HTTPS site access so the extension can discover supported tables on hosted and self-hosted sites. See the [privacy policy](PRIVACY.md) for what the extension reads and stores.

## Develop

The extension loads directly from `extension/`. Use Node.js and npm for the tests. The browser suite uses installed English-language Chrome on Windows and a fresh test profile.

```sh
npm ci
node --test tests/adapter.test.cjs
node tests/browser.cjs
```

## License

[MIT](LICENSE)
