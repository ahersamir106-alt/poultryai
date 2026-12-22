# Flockwise

Flockwise is a responsive, installable poultry-farm dashboard. It runs in a web browser on desktop and mobile, stores records in that browser, and can cache the app for offline use.

## Features

- Dashboard for live birds, average and total batch weight, today's and cumulative feed, mortality, and feed conversion ratio (FCR).
- Daily batch records for feed, water, mortality, average weight, medicine notes, and observations.
- Editable batch history, batch deletion, summary metrics, and CSV export.
- Offline symptom guidance with possible causes and practical next steps.
- Optional Gemini responses using a user-provided API key; selected symptoms and notes are sent to Google only when enabled.
- Local photo preview to document a concern and share it with a veterinarian. Photos are not analyzed or uploaded.
- Installable PWA with offline app shell.

## Run locally

Serve this folder over `localhost` or HTTPS (for example, with the VS Code Live Server extension). Opening `index.html` directly works for basic use, but browsers require a secure origin to enable installation and offline service-worker caching.

## Free hosting with GitHub Pages

1. Create a public GitHub repository and upload the files in this folder to its root.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/(root)`, then save.
4. Open the published HTTPS URL shown on the Pages settings screen. On mobile, use the browser's **Add to Home Screen** / **Install app** option.

GitHub Pages hosts static files for free. A custom domain is optional.

## Data and health guidance

Farm records are stored in browser storage on each device and are not uploaded or synchronized between devices. Export CSV backups regularly. The local symptom guide works offline. To enable Gemini, open **Flock assistant → Gemini settings** and enter a Gemini API key from Google AI Studio. If connected, selected symptom labels and extra context are sent to Google as prompt text; photos and farm records are not included in the request. The API key is kept in the current tab's session storage, sent to Google for authentication, and cleared when the tab session ends or the user clears it. Since this static app calls Google directly, the key can be inspected in the browser while in use; use a restricted key and avoid shared devices. This static app does not provide Google account sign-in or multi-user login.

The symptom checker is educational, not a diagnosis or prescription. It does not recommend medicines or doses. Contact a licensed poultry veterinarian for diagnosis and treatment, especially for sudden or increasing deaths.

FCR is calculated as cumulative feed consumed (kg) ÷ current live body weight (kg). Current live body weight is the live bird count multiplied by the latest average weight, converted to kilograms.

## Photo-model status

The photo picker is only a local preview; this app does **not** identify diseases from images, and no model has been trained or included. A quick dataset review found limitations that make it unsafe to present an unvalidated model as a diagnostic feature:

- [Evet-Africa poultry disease dataset](https://huggingface.co/datasets/Evet-Africa/poultry-disease-dataset) describes about 406 lesion/sign images with an AGPL-3.0 license, including farm and post-mortem imagery. Its published YOLO configuration points both training and validation at the same `images` directory, so it does not demonstrate independent validation.
- [Chicken feces dataset](https://huggingface.co/datasets/iagovarela/poultry-disease-dataset) describes 9,611 dropping images in four classes. Its card does not state a dataset license, and droppings photos are not equivalent to photos of a sick bird.
- The [published EfficientNet model](https://huggingface.co/Jaysum/efficientnet_poultry_disease_model.keras) is about 215 MB and tagged Apache-2.0, but its model card does not establish suitable clinical accuracy or a reliable on-device browser runtime.

Before adding automated image predictions, select a dataset with clear reuse rights and images matching the intended photo workflow, create bird/farm-separated train/validation/test splits, and have poultry professionals validate performance and false negatives. A diagnosis or medicine recommendation should not be inferred from a photo alone.
