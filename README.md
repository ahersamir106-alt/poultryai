# Flockwise

Flockwise is a responsive, installable poultry-farm dashboard. It runs in a web browser on desktop and mobile, stores records in that browser, and can cache the app for offline use.

## Features

- Dashboard for live birds, average and total batch weight, cumulative feed and bag count, mortality count and mortality percentage, and feed conversion ratio (FCR).
- Batch setup includes starting birds, starting average weight, and feed bag weight.
- Daily batch records take feed consumption in bags and calculate the equivalent kilograms automatically, alongside water, mortality, average weight, medicine, and notes.
- A dedicated batch-management tab for creating and deleting batches, editable batch history, summary metrics, and CSV export.
- A bird-lifting tab that records date, batch, vehicle number, birds lifted, and total weight in kilograms; lifted birds reduce the batch's live count.
- Installable PWA with offline app shell.

## Run locally

Serve this folder over `localhost` or HTTPS (for example, with the VS Code Live Server extension). Opening `index.html` directly works for basic use, but browsers require a secure origin to enable installation and offline service-worker caching.

## Free hosting with GitHub Pages

1. Create a public GitHub repository and upload the files in this folder to its root.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/(root)`, then save.
4. Open the published HTTPS URL shown on the Pages settings screen. On mobile, use the browser's **Add to Home Screen** / **Install app** option.

GitHub Pages hosts static files for free. A custom domain is optional. When the browser supports the install prompt, use **Install Flockwise** in the navigation menu; otherwise use the browser's **Add to Home Screen** option.

## Data and feed calculations

Farm records are stored in browser storage on each device and are not uploaded or synchronized between devices. Export CSV backups regularly. Daily feed quantities are entered as bags and converted to kilograms using the selected batch's bag weight. For older batches without a bag weight, select a batch and set its bag weight in the daily-entry form before recording feed; existing kilogram records are preserved and displayed as equivalent bags.

FCR is calculated as cumulative feed consumed (kg) ÷ current live body weight (kg). Current live body weight is the live bird count multiplied by the latest average weight, converted to kilograms.

Mortality percentage is cumulative recorded mortality divided by the batch's starting bird count, shown on the dashboard and batch report.
