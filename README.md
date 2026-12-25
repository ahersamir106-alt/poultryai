# Swapnil Poultry Farm

Swapnil Poultry Farm is a responsive, installable poultry-farm dashboard. It runs in a web browser on desktop and mobile, can sync farm records through Supabase, and caches the app for offline use.

## Features

- Dashboard for live birds, average and total batch weight, cumulative feed and bag count, mortality count and mortality percentage, and feed conversion ratio (FCR).
- Batch setup includes starting birds, starting average weight, and feed bag weight.
- Daily batch records take feed consumption in bags and calculate the equivalent kilograms automatically, alongside water, mortality, average weight, medicine, and notes.
- A dedicated batch-management tab for creating and deleting batches, editable batch history, summary metrics, and CSV export.
- A bird-lifting tab that records date, batch, vehicle number, birds lifted, and total weight in kilograms; average body weight is calculated for each entry and lifted birds reduce the batch's live count.
- Admin-provisioned username/password accounts with per-user cloud data, so the same farm can be monitored from multiple devices.
- Installable PWA with offline app shell.

## Run locally

Serve this folder over `localhost` or HTTPS (for example, with the VS Code Live Server extension). Opening `index.html` directly works for basic use, but browsers require a secure origin to enable installation and offline service-worker caching.

## Free hosting with GitHub Pages

1. Create a public GitHub repository and upload the files in this folder to its root.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/(root)`, then save.
4. Open the published HTTPS URL shown on the Pages settings screen. On mobile, use the browser's **Add to Home Screen** / **Install app** option.

GitHub Pages hosts static files for free. A custom domain is optional. When the browser supports the install prompt, use **Install Swapnil Poultry Farm** in the navigation menu; otherwise use the browser's **Add to Home Screen** option.

## Data and feed calculations

Farm records are stored locally and, when Supabase is configured and the user is signed in, synchronized to that user's cloud record. Open dashboards check for other-device changes every 15 seconds; offline changes remain on the device and sync when the connection returns. Because each account currently syncs one full farm record, avoid editing the same account on multiple devices at the same time. To configure cloud access:

1. Create a Supabase project and run [supabase-schema.sql](./supabase-schema.sql) in its SQL Editor.
2. In Authentication settings, disable public signups. Add each account as a confirmed user with an email such as `username@users.flockwise.invalid` and a password; users sign in with only the `username` part. Password resets are handled by the administrator.
3. Add the Supabase project URL and public anon/publishable key to [backend-config.js](./backend-config.js), then deploy the app over HTTPS.

The app's public key is safe to include in the client only because the SQL schema enforces per-user row-level security. Never put a Supabase service-role key in the browser app. On a first sign-in, existing local records can be uploaded to that account; when another device has already created cloud data, that cloud copy takes precedence over its local copy.

Daily feed quantities are entered as bags and converted to kilograms using the selected batch's bag weight. For older batches without a bag weight, select a batch and set its bag weight in the daily-entry form before recording feed; existing kilogram records are preserved and displayed as equivalent bags.

FCR is calculated as cumulative feed consumed (kg) ÷ (current live body weight + total weight lifted). Current live body weight is the live bird count multiplied by the latest average weight, converted to kilograms. Total batch weight includes both current live body weight and the weight of birds already lifted.

Mortality percentage is cumulative recorded mortality divided by the batch's starting bird count, shown on the dashboard and batch report.
