# Vertical View privacy policy

Last updated November 19, 2026.

Vertical View is an independent Chrome extension maintained by Leonid Kurepin. It lets you read and compare rows in Acumatica tables.

## Data used on your device

A discovery script looks for compatible Acumatica tables on HTTP and HTTPS pages where Chrome allows the extension to run. Once it finds a compatible table, the extension loads the table integration. It reads loaded field names and displayed values, record identity and selection, and the table state needed to compare rows and use existing editors. Values and search text used for comparison stay in page memory. Hidden data is excluded from the comparison, and detected password fields are masked.

The extension stores pause state and preferences for field order and the differences filter in Chrome's local extension storage. The preference key includes the hostname and a screen or page identifier and table identifier. Chrome keeps the website grants. On supported Acumatica screens the toolbar popup reads the site accent color to match the table. The extension does not store business record values, record keys, or search history.

The extension has no server, analytics, advertising, or telemetry. It does not send data to its maintainer or third parties, sell data, or use it for advertising or credit decisions. Changes you make with the application's native editors can be sent to your Acumatica server through the application's existing actions and callbacks.

## Permissions and controls

- **scripting** loads the packaged integration after the discovery script recognizes a compatible table.
- **storage** saves settings locally on your device.
- **HTTP/HTTPS website access** lets discovery run automatically on hosted and self-hosted Acumatica installations, which can use any hostname. Chrome requests this access during installation or update. Use Chrome’s Site access controls to restrict it.

**Pause** stops the overlay across sites. Uninstall the extension to clear its local storage and grants.

Vertical View’s use of this data complies with the Chrome Web Store User Data Policy, including the Limited Use requirements.

## Contact

Use the **Issues** tab of the Vertical View source repository to contact the maintainer about this policy or the extension. Avoid sharing personal or business information in public reports.
