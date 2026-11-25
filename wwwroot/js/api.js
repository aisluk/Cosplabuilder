/* ==========================================================================
   Cosplabuilder — Vue 3 Reactive State Store & JSON REST / OAuth 2.0 Client
   All client-server communication happens via JSON REST APIs + Bearer JWT.
   ========================================================================== */

(() => {
    const { reactive } = Vue;

    const ACCESS_KEY = "cb_access_token";
    const REFRESH_KEY = "cb_refresh_token";

    function readStorage(key) {
        try {
            return window.sessionStorage.getItem(key) || "";
        } catch {
            return "";
        }
    }

    function writeStorage(key, value) {
        try {
            if (value) {
                window.sessionStorage.setItem(key, value);
            } else {
                window.sessionStorage.removeItem(key);
            }
        } catch {
            // ignore storage errors in restricted environments
        }
    }

    const store = reactive({
        initialized: false,
        user: null,
        tokenInfo: null,
        accessToken: readStorage(ACCESS_KEY),
        refreshToken: readStorage(REFRESH_KEY),
        pendingRequests: 0,
        lastEtag: null,
        toasts: [],
        lookups: {
            projectStatuses: ["Planned", "Active", "Completed", "Abandoned"],
            partTypes: ["Jewelry", "Wig", "Weapon", "Prop", "Outfit", "Accessory", "Shoes", "Gloves", "Other"],
            taskTypes: ["Buy", "Make", "Order", "Test", "Research", "Photograph"],
            toolTypes: ["Other", "Measurement", "Marking", "Lighting", "Pressing", "Cutting", "Burning", "Styling", "Makeup"],
            materialTypes: ["Fabric", "Craft", "Hardware", "Glue", "Wood", "Paint", "Paper", "Plastic", "Resin", "Electronics", "Wire", "Other"],
            referenceTypes: ["Character", "Costume", "Prop", "Makeup", "Wig", "Accessories", "Other"],
            languages: [{ code: "English", name: "English" }, { code: "Lithuanian", name: "Lithuanian" }],
            currencies: [{ code: "EUR", name: "Euro" }, { code: "USD", name: "US Dollar" }]
        }
    });

    let nextToastId = 1;

    function notify(type, title, message, durationMs = 4500) {
        const id = nextToastId++;
        store.toasts.push({ id, type, title, message });
        if (durationMs > 0) {
            window.setTimeout(() => dismissToast(id), durationMs);
        }
    }

    function dismissToast(id) {
        const idx = store.toasts.findIndex((t) => t.id === id);
        if (idx !== -1) {
            store.toasts.splice(idx, 1);
        }
    }

    function setTokens(accessToken, refreshToken) {
        store.accessToken = accessToken || "";
        writeStorage(ACCESS_KEY, store.accessToken);

        if (typeof refreshToken === "string") {
            store.refreshToken = refreshToken;
            writeStorage(REFRESH_KEY, store.refreshToken);
        }
    }

    function clearSessionState() {
        store.user = null;
        store.tokenInfo = null;
        setTokens("", "");
    }

    function buildQuery(params) {
        const qs = new URLSearchParams();
        if (!params) return "";
        Object.entries(params).forEach(([k, v]) => {
            if (v !== undefined && v !== null && String(v).trim() !== "") {
                qs.append(k, String(v));
            }
        });
        const str = qs.toString();
        return str ? `?${str}` : "";
    }

    let activeRefreshPromise = null;

    async function refreshSession(silent = false) {
        if (activeRefreshPromise) {
            return activeRefreshPromise;
        }

        activeRefreshPromise = (async () => {
            const clientId = store.tokenInfo?.clientId || "cosplabuilder-mobile";
            try {
                store.pendingRequests++;
                const res = await fetch("/api/auth/refresh", {
                    method: "POST",
                    credentials: "same-origin",
                    headers: {
                        "Accept": "application/json",
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        refresh_token: store.refreshToken || "",
                        client_id: clientId
                    })
                });

                const payload = await res.json().catch(() => null);
                if (!res.ok || !payload?.access_token) {
                    if (!silent) {
                        notify("warning", "Session Refresh Failed", payload?.error_description || payload?.message || "Please sign in again.");
                    }
                    clearSessionState();
                    return false;
                }

                setTokens(payload.access_token, payload.refresh_token ?? store.refreshToken);
                if (payload.user) {
                    store.user = payload.user;
                }
                await hydrateSession(true);
                if (!silent) {
                    notify("success", "Token Refreshed", "Issued a fresh short-lived JWT access token and rotated refresh token.");
                }
                return true;
            } catch {
                clearSessionState();
                return false;
            } finally {
                store.pendingRequests = Math.max(0, store.pendingRequests - 1);
                activeRefreshPromise = null;
            }
        })();

        return activeRefreshPromise;
    }

    async function apiFetch(url, options = {}) {
        const {
            method = "GET",
            body = null,
            isFormData = false,
            headers: customHeaders = {},
            useIfNoneMatch = false,
            skipAuthRetry = false,
            suppressLoader = false
        } = options;

        const headers = {
            "Accept": "application/json",
            ...customHeaders
        };

        if (store.accessToken) {
            headers["Authorization"] = `Bearer ${store.accessToken}`;
        }

        if (useIfNoneMatch && store.lastEtag) {
            headers["If-None-Match"] = store.lastEtag;
        }

        const fetchOpts = {
            method,
            headers,
            credentials: "same-origin"
        };

        if (body !== null && body !== undefined && method !== "GET" && method !== "HEAD") {
            if (isFormData) {
                fetchOpts.body = body;
            } else if (typeof body === "string") {
                if (!headers["Content-Type"]) {
                    headers["Content-Type"] = "application/json";
                }
                fetchOpts.body = body;
            } else {
                headers["Content-Type"] = "application/json";
                fetchOpts.body = JSON.stringify(body);
            }
        }

        if (!suppressLoader) {
            store.pendingRequests++;
        }

        try {
            const response = await fetch(url, fetchOpts);
            const etag = response.headers.get("ETag");
            if (etag) {
                store.lastEtag = etag;
            }

            if (response.status === 401 && !skipAuthRetry && store.refreshToken && !url.startsWith("/api/auth/") && !url.startsWith("/oauth/token")) {
                const refreshed = await refreshSession(true);
                if (refreshed) {
                    return await apiFetch(url, { ...options, skipAuthRetry: true });
                }
            }

            if (response.status === 204 || response.status === 304) {
                return {
                    status: response.status,
                    headers: response.headers,
                    data: null
                };
            }

            const rawText = await response.text();
            let parsed = null;
            try {
                parsed = rawText ? JSON.parse(rawText) : null;
            } catch {
                parsed = { message: rawText };
            }

            if (!response.ok) {
                const msg = parsed?.message || parsed?.error_description || parsed?.error || response.statusText || "Request failed";
                throw {
                    status: response.status,
                    error: parsed?.error || response.statusText,
                    message: msg,
                    data: parsed
                };
            }

            return {
                status: response.status,
                headers: response.headers,
                data: parsed
            };
        } finally {
            if (!suppressLoader) {
                store.pendingRequests = Math.max(0, store.pendingRequests - 1);
            }
        }
    }

    async function hydrateSession(skipRefresh = false) {
        try {
            const res = await apiFetch("/api/auth/me", { skipAuthRetry: skipRefresh, suppressLoader: true });
            const d = res.data;
            store.user = {
                id: d.id,
                username: d.username,
                email: d.email,
                role: d.role,
                userType: d.userType,
                language: d.language,
                currency: d.currency,
                avatarUrl: d.avatarUrl
            };
            store.tokenInfo = d.token || null;
            return true;
        } catch {
            if (!skipRefresh && store.refreshToken) {
                const ok = await refreshSession(true);
                if (ok) return true;
            }
            store.user = null;
            store.tokenInfo = null;
            return false;
        } finally {
            store.initialized = true;
        }
    }

    async function loadLookups() {
        try {
            const res = await apiFetch("/api/lookups", { suppressLoader: true });
            if (res.data) {
                store.lookups = res.data;
            }
        } catch {
            // keep default fallback lookups
        }
    }

    const api = {
        store,
        notify,
        dismissToast,
        hydrateSession,
        loadLookups,
        refreshSession,
        apiFetch,

        auth: {
            async login(usernameOrEmail, password) {
                const res = await apiFetch("/api/auth/login", {
                    method: "POST",
                    skipAuthRetry: true,
                    body: {
                        usernameOrEmail,
                        password,
                        clientId: "cosplabuilder-mobile"
                    }
                });
                setTokens(res.data.access_token, res.data.refresh_token || "");
                store.user = res.data.user;
                await hydrateSession(true);
                return res.data;
            },

            async register(payload) {
                const res = await apiFetch("/api/auth/register", {
                    method: "POST",
                    skipAuthRetry: true,
                    body: {
                        ...payload,
                        clientId: "cosplabuilder-mobile"
                    }
                });
                setTokens(res.data.access_token, res.data.refresh_token || "");
                store.user = res.data.user;
                await hydrateSession(true);
                return res.data;
            },

            async externalLogin(provider, token) {
                const res = await apiFetch(`/api/auth/external/${encodeURIComponent(provider)}`, {
                    method: "POST",
                    skipAuthRetry: true,
                    body: {
                        provider,
                        token,
                        clientId: "cosplabuilder-mobile"
                    }
                });
                setTokens(res.data.access_token, res.data.refresh_token || "");
                store.user = res.data.user;
                await hydrateSession(true);
                return res.data;
            },

            async logout(revokeAll = false) {
                try {
                    await apiFetch("/api/auth/logout", {
                        method: "POST",
                        skipAuthRetry: true,
                        body: {
                            refresh_token: store.refreshToken || null,
                            revoke_all: revokeAll
                        }
                    });
                } catch {
                    // clear local session even if server already expired the token
                }
                clearSessionState();
            },

            async updatePreferences(dto) {
                const res = await apiFetch("/api/auth/preferences", {
                    method: "PUT",
                    body: dto
                });
                if (res.data?.access_token) {
                    setTokens(res.data.access_token, res.data.refresh_token || store.refreshToken);
                }
                if (res.data?.user) {
                    store.user = res.data.user;
                }
                await hydrateSession(true);
                return res.data;
            }
        },

        projects: {
            list: (params) => apiFetch(`/api/projects${buildQuery(params)}`).then((r) => r.data),
            get: (id) => apiFetch(`/api/projects/${id}`).then((r) => r.data),
            create: (dto) => apiFetch("/api/projects", { method: "POST", body: dto }).then((r) => r.data),
            update: (id, dto) => apiFetch(`/api/projects/${id}`, { method: "PUT", body: dto }).then((r) => r.data),
            remove: (id) => apiFetch(`/api/projects/${id}`, { method: "DELETE" })
        },

        parts: {
            list: (projectId, params) => {
                const base = projectId ? `/api/projects/${projectId}/parts` : "/api/parts";
                return apiFetch(`${base}${buildQuery(params)}`).then((r) => r.data);
            },
            get: (partId, projectId) => {
                const url = projectId ? `/api/projects/${projectId}/parts/${partId}` : `/api/parts/${partId}`;
                return apiFetch(url).then((r) => r.data);
            },
            create: (projectId, dto) => apiFetch(`/api/projects/${projectId}/parts`, { method: "POST", body: dto }).then((r) => r.data),
            update: (partId, dto, projectId) => {
                const url = projectId ? `/api/projects/${projectId}/parts/${partId}` : `/api/parts/${partId}`;
                return apiFetch(url, { method: "PUT", body: dto }).then((r) => r.data);
            },
            remove: (partId, projectId) => {
                const url = projectId ? `/api/projects/${projectId}/parts/${partId}` : `/api/parts/${partId}`;
                return apiFetch(url, { method: "DELETE" });
            }
        },

        tasks: {
            list: (projectId, partId, params) => {
                const base = (projectId && partId) ? `/api/projects/${projectId}/parts/${partId}/tasks` : "/api/tasks";
                return apiFetch(`${base}${buildQuery(params)}`).then((r) => r.data);
            },
            get: (taskId, projectId, partId) => {
                const url = (projectId && partId)
                    ? `/api/projects/${projectId}/parts/${partId}/tasks/${taskId}`
                    : `/api/tasks/${taskId}`;
                return apiFetch(url).then((r) => r.data);
            },
            create: (projectId, partId, dto) => apiFetch(`/api/projects/${projectId}/parts/${partId}/tasks`, { method: "POST", body: dto }).then((r) => r.data),
            update: (taskId, dto, projectId, partId) => {
                const url = (projectId && partId)
                    ? `/api/projects/${projectId}/parts/${partId}/tasks/${taskId}`
                    : `/api/tasks/${taskId}`;
                return apiFetch(url, { method: "PUT", body: dto }).then((r) => r.data);
            },
            remove: (taskId, projectId, partId) => {
                const url = (projectId && partId)
                    ? `/api/projects/${projectId}/parts/${partId}/tasks/${taskId}`
                    : `/api/tasks/${taskId}`;
                return apiFetch(url, { method: "DELETE" });
            }
        },

        references: {
            create: (projectId, dto) => apiFetch(`/api/projects/${projectId}/references`, { method: "POST", body: dto }).then((r) => r.data),
            remove: (projectId, refId) => apiFetch(`/api/projects/${projectId}/references/${refId}`, { method: "DELETE" })
        },

        tools: {
            list: (params) => apiFetch(`/api/tools${buildQuery(params)}`).then((r) => r.data),
            get: (id) => apiFetch(`/api/tools/${id}`).then((r) => r.data),
            create: (dto) => apiFetch("/api/tools", { method: "POST", body: dto }).then((r) => r.data),
            update: (id, dto) => apiFetch(`/api/tools/${id}`, { method: "PUT", body: dto }).then((r) => r.data),
            remove: (id) => apiFetch(`/api/tools/${id}`, { method: "DELETE" })
        },

        materials: {
            list: (params) => apiFetch(`/api/materials${buildQuery(params)}`).then((r) => r.data),
            get: (id) => apiFetch(`/api/materials/${id}`).then((r) => r.data),
            create: (dto) => apiFetch("/api/materials", { method: "POST", body: dto }).then((r) => r.data),
            update: (id, dto) => apiFetch(`/api/materials/${id}`, { method: "PUT", body: dto }).then((r) => r.data),
            remove: (id) => apiFetch(`/api/materials/${id}`, { method: "DELETE" })
        },

        dashboard: {
            get: (userId) => apiFetch(userId ? `/api/dashboard/${userId}` : "/api/dashboard").then((r) => r.data)
        },

        images: {
            upload: (file, altText) => {
                const fd = new FormData();
                fd.append("file", file);
                if (altText) fd.append("altText", altText);
                return apiFetch("/api/images", { method: "POST", body: fd, isFormData: true }).then((r) => r.data);
            }
        },

        lookups: {
            get: () => apiFetch("/api/lookups").then((r) => r.data),
            add: (category, name) => apiFetch(`/api/lookups/${encodeURIComponent(category)}`, { method: "POST", body: { name } }).then((r) => r.data)
        },

        admin: {
            getUsers: () => apiFetch("/api/admin/users").then((r) => r.data),
            promoteUser: (id) => apiFetch(`/api/admin/users/${id}/promote`, { method: "POST" }).then((r) => r.data)
        },

        oauth: {
            discovery: () => apiFetch("/.well-known/oauth-authorization-server").then((r) => r.data),
            rawRequest: async (method, url, bodyText, useIfNoneMatch = false) => {
                const headers = { "Accept": "application/json" };
                if (store.accessToken) {
                    headers["Authorization"] = `Bearer ${store.accessToken}`;
                }
                if (useIfNoneMatch && store.lastEtag) {
                    headers["If-None-Match"] = store.lastEtag;
                }

                const opts = { method, headers, credentials: "same-origin", redirect: "manual" };
                if ((method === "POST" || method === "PUT" || method === "PATCH") && bodyText && bodyText.trim().length > 0) {
                    if (bodyText.trim().startsWith("{") || bodyText.trim().startsWith("[")) {
                        headers["Content-Type"] = "application/json";
                    } else {
                        headers["Content-Type"] = "application/x-www-form-urlencoded";
                    }
                    opts.body = bodyText;
                }

                store.pendingRequests++;
                try {
                    const response = await fetch(url, opts);
                    const etag = response.headers.get("ETag");
                    if (etag) store.lastEtag = etag;
                    const locationHeader = response.headers.get("Location");

                    let text = "";
                    if (response.status !== 204 && response.status !== 304) {
                        text = await response.text();
                        try {
                            text = JSON.stringify(JSON.parse(text), null, 2);
                        } catch {
                            // keep raw text
                        }
                    }

                    return {
                        status: response.status,
                        statusText: response.statusText,
                        etag,
                        locationHeader,
                        body: text
                    };
                } finally {
                    store.pendingRequests = Math.max(0, store.pendingRequests - 1);
                }
            }
        }
    };

    window.CosplaStore = store;
    window.CosplaApi = api;
})();
