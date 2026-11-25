/* ==========================================================================
   Cosplabuilder — Utility script for fallback MVC pages (/oauth/authorize, /Home/Error)
   Handles mobile hamburger toggle and image error fallback without browser alerts.
   ========================================================================== */

document.addEventListener("DOMContentLoaded", () => {
    const hamburger = document.getElementById("cb-layout-hamburger");
    const drawer = document.getElementById("cb-layout-drawer");
    if (hamburger && drawer) {
        hamburger.addEventListener("click", () => {
            const next = !drawer.classList.contains("is-open");
            drawer.classList.toggle("is-open", next);
            hamburger.classList.toggle("is-open", next);
            hamburger.setAttribute("aria-expanded", next ? "true" : "false");
        });
    }

    const fallbackSvg = "data:image/svg+xml;utf8," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
        '<rect width="100%" height="100%" fill="#162033"/>' +
        '<text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#a5b4fc" font-family="sans-serif" font-size="14" font-weight="bold">Image Preview</text>' +
        '</svg>'
    );

    document.querySelectorAll("img").forEach((img) => {
        img.addEventListener("error", () => {
            if (img.dataset.fallbackApplied === "true") return;
            img.dataset.fallbackApplied = "true";
            img.src = fallbackSvg;
        });
    });
});
