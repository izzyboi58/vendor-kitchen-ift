'use strict';

(function configureKitchenApi() {
  // The customer ordering site ships inside the Vendor Kitchen deployment,
  // so it always calls the REST API on its own origin (no CORS needed).
  // An explicit override still wins for local experiments.
  const override = window.IFT_API_BASE_URL
    || document.querySelector('meta[name="ift-api-base"]')?.content;

  window.IFT_API_BASE_URL = (override || window.location.origin).replace(/\/+$/, '');
})();
