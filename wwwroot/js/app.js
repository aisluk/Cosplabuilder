/* ==========================================================================
   Cosplabuilder — Vue 3 Client-Side Single Page Application (app.js)
   Communicates exclusively via JSON REST & OAuth 2.0 endpoints.
   Zero native alert() or confirm() dialogs.
   ========================================================================== */

(() => {
    const { createApp, ref, reactive, computed, watch, onMounted, onUnmounted } = Vue;
    const store = window.CosplaStore;
    const api = window.CosplaApi;

    const FALLBACK_SVG = "data:image/svg+xml;utf8," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
        '<rect width="100%" height="100%" fill="#162033"/>' +
        '<text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#a5b4fc" font-family="sans-serif" font-size="14" font-weight="bold">Cosplabuilder Image</text>' +
        '</svg>'
    );

    const DEFAULT_AVATAR_SVG = "data:image/svg+xml;utf8," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
        '<rect width="64" height="64" fill="#1e1b4b"/>' +
        '<circle cx="32" cy="24" r="12" fill="#8b5cf6"/>' +
        '<path d="M12 56c0-11 9-18 20-18s20 7 20 18" fill="#8b5cf6"/>' +
        '</svg>'
    );

    const CbIcon = {
        props: {
            name: { type: String, required: true },
            cls: { type: String, default: "cb-icon" }
        },
        template: `<svg :class="cls" aria-hidden="true"><use :href="'/icons/cb-icons.svg#' + name"></use></svg>`
    };

    const app = createApp({
        components: { CbIcon },
        setup() {
            const currentPath = ref(window.location.pathname || "/");
            const currentSearch = ref(window.location.search || "");
            const mobileMenuOpen = ref(false);

            const isAuth = computed(() => Boolean(store.user));
            const isAdmin = computed(() => store.user?.role === "Admin");
            const roleLabel = computed(() => store.user?.role || "Guest");
            const roleBadgeClass = computed(() => {
                if (roleLabel.value === "Admin") return "cb-badge cb-role-admin";
                if (roleLabel.value === "Member") return "cb-badge cb-role-member";
                return "cb-badge cb-role-guest";
            });

            // Route parser
            const route = computed(() => {
                const raw = (currentPath.value || "/").replace(/\/+$/, "") || "/";
                const lower = raw.toLowerCase();

                if (lower === "/" || lower === "/home" || lower === "/home/index") {
                    return { name: "home" };
                }
                if (lower === "/projects" || lower === "/data" || lower === "/data/index") {
                    return { name: "projects" };
                }
                const taskMatch = raw.match(/^\/projects\/(\d+)\/parts\/(\d+)(?:\/tasks)?$/i);
                if (taskMatch) {
                    return { name: "partTasks", projectId: Number(taskMatch[1]), partId: Number(taskMatch[2]) };
                }
                const projMatch = raw.match(/^\/projects\/(\d+)(?:\/parts)?$/i);
                if (projMatch) {
                    return { name: "projectDetail", projectId: Number(projMatch[1]) };
                }
                if (lower === "/tools" || lower === "/workshop" || lower === "/workshop/tools") {
                    return { name: "tools" };
                }
                if (lower === "/materials" || lower === "/workshop/materials") {
                    return { name: "materials" };
                }
                if (lower === "/dashboard" || lower === "/profile" || lower === "/profile/index") {
                    return { name: "dashboard" };
                }
                if (lower === "/login" || lower === "/login/index") {
                    return { name: "login" };
                }
                if (lower === "/register" || lower === "/register/index") {
                    return { name: "register" };
                }
                if (lower === "/api-console" || lower === "/admin" || lower === "/home/admin") {
                    return { name: "apiConsole" };
                }
                return { name: "home" };
            });

            function navigate(to) {
                mobileMenuOpen.value = false;
                if (!to) return;
                const url = new URL(to, window.location.origin);
                if (url.pathname === currentPath.value && url.search === currentSearch.value) {
                    loadRouteData();
                    return;
                }
                window.history.pushState({}, "", url.pathname + url.search);
                currentPath.value = url.pathname;
                currentSearch.value = url.search;
                window.scrollTo({ top: 0, behavior: "smooth" });
            }

            function handlePopState() {
                currentPath.value = window.location.pathname || "/";
                currentSearch.value = window.location.search || "";
                mobileMenuOpen.value = false;
            }

            function handleKeyDown(e) {
                if (e.key === "Escape") {
                    closeAllModals();
                    mobileMenuOpen.value = false;
                }
            }

            function canManage(ownerUserId) {
                if (!store.user) return false;
                if (isAdmin.value) return true;
                return Number(store.user.id) === Number(ownerUserId);
            }

            function statusBadgeClass(status) {
                switch (status) {
                    case "Active": return "cb-badge cb-status-active";
                    case "Completed": return "cb-badge cb-status-completed";
                    case "Abandoned": return "cb-badge cb-status-abandoned";
                    default: return "cb-badge cb-status-planned";
                }
            }

            function onImgError(e) {
                if (e.target && e.target.dataset.fallbackApplied !== "true") {
                    e.target.dataset.fallbackApplied = "true";
                    e.target.src = FALLBACK_SVG;
                }
            }

            function resolveAvatar(url) {
                return url && url.trim() ? url : DEFAULT_AVATAR_SVG;
            }

            // ------------------------------------------------------------------
            // View States
            // ------------------------------------------------------------------
            const homeLoading = ref(false);
            const homeProjects = ref([]);
            const homeStats = reactive({ totalProjects: 0, totalParts: 0, totalTasks: 0 });

            const projectsLoading = ref(false);
            const projectsList = ref([]);
            const projectsMeta = reactive({ page: 1, pageSize: 6, totalItems: 0, totalPages: 1 });
            const projectFilters = reactive({ search: "", status: "", sortBy: "", pageSize: 6 });

            const detailLoading = ref(false);
            const currentProject = ref(null);
            const projectParts = ref([]);
            const partsMeta = reactive({ page: 1, pageSize: 6, totalItems: 0, totalPages: 1 });
            const partFilters = reactive({ search: "", type: "" });
            const ownedMaterials = ref([]);

            const tasksLoading = ref(false);
            const currentPart = ref(null);
            const partTasks = ref([]);
            const tasksMeta = reactive({ page: 1, pageSize: 8, totalItems: 0, totalPages: 1 });
            const taskFilters = reactive({ search: "", type: "", completed: "" });

            const toolsLoading = ref(false);
            const toolsList = ref([]);
            const toolFilters = reactive({ search: "", type: "" });

            const materialsLoading = ref(false);
            const materialsList = ref([]);
            const materialFilters = reactive({ search: "", type: "" });

            const dashboardLoading = ref(false);
            const dashboardData = ref(null);
            const dashboardTargetUserId = ref("");
            const adminUsers = ref([]);
            const revokeAllOnLogout = ref(false);
            const prefForm = reactive({
                language: "English",
                currency: "EUR",
                newPassword: "",
                avatarFile: null,
                avatarPreview: "",
                saving: false
            });

            // Login & Register forms
            const loginForm = reactive({
                usernameOrEmail: "",
                password: "",
                externalProvider: "google",
                externalToken: "",
                submitting: false,
                error: ""
            });

            const registerForm = reactive({
                username: "",
                email: "",
                password: "",
                confirmPassword: "",
                language: "English",
                currency: "EUR",
                avatarFile: null,
                avatarPreview: "",
                submitting: false,
                error: ""
            });

            // API & OAuth Console state
            const consoleState = reactive({
                method: "GET",
                url: "/api/projects?page=1&pageSize=4",
                body: "",
                output: "Select a preset or click Execute Request to inspect live JSON responses and HTTP status codes.",
                running: false
            });

            // ------------------------------------------------------------------
            // Modal State (Projects, Parts, Tasks, Tools, Materials, Refs, Lookups, Delete)
            // ------------------------------------------------------------------
            const projectModal = reactive({
                open: false,
                mode: "create",
                saving: false,
                error: "",
                imageFile: null,
                imagePreview: "",
                imageAlt: "",
                form: {
                    id: null,
                    name: "",
                    fandom: "",
                    character: "",
                    description: "",
                    progress: 0,
                    creationDate: "",
                    completionDate: "",
                    budget: "",
                    status: "Planned",
                    isPublic: false,
                    imageId: null
                }
            });

            const partModal = reactive({
                open: false,
                mode: "create",
                saving: false,
                error: "",
                imageFile: null,
                imagePreview: "",
                imageAlt: "",
                form: {
                    id: null,
                    projectId: 0,
                    name: "",
                    description: "",
                    price: 0,
                    time: 0,
                    progress: 0,
                    type: "Other",
                    imageId: null,
                    linkedMaterialIds: []
                }
            });

            const taskModal = reactive({
                open: false,
                mode: "create",
                saving: false,
                error: "",
                form: {
                    id: null,
                    projectId: 0,
                    partId: 0,
                    name: "",
                    description: "",
                    time: 1,
                    type: "Make",
                    isCompleted: false,
                    completionDate: ""
                }
            });

            const toolModal = reactive({
                open: false,
                mode: "create",
                saving: false,
                error: "",
                imageFile: null,
                imagePreview: "",
                imageAlt: "",
                form: {
                    id: null,
                    name: "",
                    description: "",
                    price: 0,
                    toolType: "Other",
                    imageId: null
                }
            });

            const materialModal = reactive({
                open: false,
                mode: "create",
                saving: false,
                error: "",
                imageFile: null,
                imagePreview: "",
                imageAlt: "",
                form: {
                    id: null,
                    name: "",
                    description: "",
                    price: 0,
                    amount: 1,
                    source: "",
                    buyDate: "",
                    materialType: "Other",
                    imageId: null
                }
            });

            const refModal = reactive({
                open: false,
                saving: false,
                error: "",
                imageFile: null,
                imagePreview: "",
                imageAlt: "",
                form: {
                    projectId: 0,
                    name: "",
                    link: "",
                    type: "Other"
                }
            });

            const lookupModal = reactive({
                open: false,
                saving: false,
                error: "",
                category: "tasktype",
                name: ""
            });

            const deleteModal = reactive({
                open: false,
                deleting: false,
                title: "",
                message: "",
                onConfirm: null
            });

            function closeAllModals() {
                projectModal.open = false;
                partModal.open = false;
                taskModal.open = false;
                toolModal.open = false;
                materialModal.open = false;
                refModal.open = false;
                lookupModal.open = false;
                deleteModal.open = false;
            }

            // ------------------------------------------------------------------
            // Data Loaders
            // ------------------------------------------------------------------
            async function loadHome() {
                homeLoading.value = true;
                try {
                    const data = await api.projects.list({ page: 1, pageSize: 6 });
                    homeProjects.value = data.items || [];
                    homeStats.totalProjects = data.totalItems || homeProjects.value.length;
                    homeStats.totalParts = homeProjects.value.reduce((acc, p) => acc + (p.partsCount || 0), 0);

                    const taskRes = await api.tasks.list(null, null, { page: 1, pageSize: 1 }).catch(() => ({ totalItems: 0 }));
                    homeStats.totalTasks = taskRes.totalItems || 0;
                } catch (err) {
                    api.notify("error", "Failed to Load Home", err.message || "Could not load projects.");
                } finally {
                    homeLoading.value = false;
                }
            }

            async function loadProjects(page = 1) {
                projectsLoading.value = true;
                try {
                    const data = await api.projects.list({
                        search: projectFilters.search,
                        status: projectFilters.status,
                        sortBy: projectFilters.sortBy,
                        page,
                        pageSize: projectFilters.pageSize
                    });
                    projectsList.value = data.items || [];
                    projectsMeta.page = data.page || 1;
                    projectsMeta.pageSize = data.pageSize || projectFilters.pageSize;
                    projectsMeta.totalItems = data.totalItems || 0;
                    projectsMeta.totalPages = data.totalPages || 1;
                } catch (err) {
                    api.notify("error", "Projects Load Error", err.message);
                } finally {
                    projectsLoading.value = false;
                }
            }

            async function loadProjectDetail(projectId, page = 1) {
                detailLoading.value = true;
                try {
                    const [proj, partsRes] = await Promise.all([
                        api.projects.get(projectId),
                        api.parts.list(projectId, {
                            search: partFilters.search,
                            type: partFilters.type,
                            page,
                            pageSize: partsMeta.pageSize
                        })
                    ]);
                    currentProject.value = proj;
                    projectParts.value = partsRes.items || [];
                    partsMeta.page = partsRes.page || 1;
                    partsMeta.totalItems = partsRes.totalItems || 0;
                    partsMeta.totalPages = partsRes.totalPages || 1;

                    if (isAuth.value) {
                        ownedMaterials.value = await api.materials.list().catch(() => []);
                    } else {
                        ownedMaterials.value = [];
                    }
                } catch (err) {
                    currentProject.value = null;
                    api.notify("error", `Project #${projectId}`, err.message);
                } finally {
                    detailLoading.value = false;
                }
            }

            async function loadPartTasks(projectId, partId, page = 1) {
                tasksLoading.value = true;
                try {
                    const [proj, part, tasksRes] = await Promise.all([
                        api.projects.get(projectId),
                        api.parts.get(partId, projectId),
                        api.tasks.list(projectId, partId, {
                            search: taskFilters.search,
                            type: taskFilters.type,
                            completed: taskFilters.completed === "" ? null : taskFilters.completed,
                            page,
                            pageSize: tasksMeta.pageSize
                        })
                    ]);
                    currentProject.value = proj;
                    currentPart.value = part;
                    partTasks.value = tasksRes.items || [];
                    tasksMeta.page = tasksRes.page || 1;
                    tasksMeta.totalItems = tasksRes.totalItems || 0;
                    tasksMeta.totalPages = tasksRes.totalPages || 1;
                    if (isAuth.value) {
                        ownedMaterials.value = await api.materials.list().catch(() => []);
                    }
                } catch (err) {
                    currentPart.value = null;
                    api.notify("error", `Part #${partId}`, err.message);
                } finally {
                    tasksLoading.value = false;
                }
            }

            async function loadTools() {
                if (!isAuth.value) {
                    toolsList.value = [];
                    return;
                }
                toolsLoading.value = true;
                try {
                    toolsList.value = await api.tools.list({ search: toolFilters.search, type: toolFilters.type });
                } catch (err) {
                    api.notify("error", "Tools Error", err.message);
                } finally {
                    toolsLoading.value = false;
                }
            }

            async function loadMaterials() {
                if (!isAuth.value) {
                    materialsList.value = [];
                    return;
                }
                materialsLoading.value = true;
                try {
                    materialsList.value = await api.materials.list({ search: materialFilters.search, type: materialFilters.type });
                } catch (err) {
                    api.notify("error", "Materials Error", err.message);
                } finally {
                    materialsLoading.value = false;
                }
            }

            async function loadDashboard(targetId = null) {
                if (!isAuth.value) {
                    dashboardData.value = null;
                    return;
                }
                dashboardLoading.value = true;
                try {
                    const data = await api.dashboard.get(targetId || null);
                    dashboardData.value = data;
                    if (data?.user) {
                        prefForm.language = data.user.language || "English";
                        prefForm.currency = data.user.currency || "EUR";
                        prefForm.newPassword = "";
                    }
                    if (isAdmin.value) {
                        adminUsers.value = await api.admin.getUsers().catch(() => []);
                    } else {
                        adminUsers.value = [];
                    }
                } catch (err) {
                    api.notify("error", "Dashboard Error", err.message);
                } finally {
                    dashboardLoading.value = false;
                }
            }

            async function loadRouteData() {
                const r = route.value;
                if (r.name === "home") await loadHome();
                else if (r.name === "projects") await loadProjects(1);
                else if (r.name === "projectDetail") await loadProjectDetail(r.projectId, 1);
                else if (r.name === "partTasks") await loadPartTasks(r.projectId, r.partId, 1);
                else if (r.name === "tools") await loadTools();
                else if (r.name === "materials") await loadMaterials();
                else if (r.name === "dashboard") await loadDashboard(dashboardTargetUserId.value || null);
            }

            watch([currentPath, () => store.initialized], () => {
                if (store.initialized) {
                    loadRouteData();
                }
            });

            // ------------------------------------------------------------------
            // Authentication & OAuth 2.0 Actions
            // ------------------------------------------------------------------
            async function submitLogin() {
                loginForm.error = "";
                if (!loginForm.usernameOrEmail.trim() || !loginForm.password) {
                    loginForm.error = "Please enter both username/email and password.";
                    return;
                }

                loginForm.submitting = true;
                try {
                    const res = await api.auth.login(loginForm.usernameOrEmail.trim(), loginForm.password);
                    loginForm.password = "";
                    api.notify("success", "Signed In", `Welcome back, ${res.user?.username || "member"}!`);

                    const qs = new URLSearchParams(currentSearch.value);
                    const returnUrl = qs.get("returnUrl");
                    if (returnUrl && returnUrl.startsWith("/")) {
                        if (returnUrl.toLowerCase().startsWith("/oauth/")) {
                            window.location.href = returnUrl;
                        } else {
                            navigate(returnUrl);
                        }
                    } else {
                        navigate("/dashboard");
                    }
                } catch (err) {
                    loginForm.error = err.message || "Invalid credentials.";
                    api.notify("error", "Sign In Failed", loginForm.error);
                } finally {
                    loginForm.submitting = false;
                }
            }

            async function submitExternalLogin() {
                loginForm.error = "";
                if (!loginForm.externalToken.trim()) {
                    loginForm.error = "Please provide an external provider token.";
                    return;
                }
                loginForm.submitting = true;
                try {
                    const res = await api.auth.externalLogin(loginForm.externalProvider, loginForm.externalToken.trim());
                    loginForm.externalToken = "";
                    api.notify("success", "External Sign In", `Signed in as ${res.user?.username} via ${loginForm.externalProvider}.`);
                    navigate("/dashboard");
                } catch (err) {
                    loginForm.error = err.message || "External authentication failed.";
                    api.notify("error", "External Auth Error", loginForm.error);
                } finally {
                    loginForm.submitting = false;
                }
            }

            async function submitRegister() {
                registerForm.error = "";
                if (!registerForm.username.trim() || !registerForm.email.trim() || !registerForm.password) {
                    registerForm.error = "Username, email, and password are required.";
                    return;
                }
                if (registerForm.password !== registerForm.confirmPassword) {
                    registerForm.error = "Passwords do not match.";
                    return;
                }

                registerForm.submitting = true;
                try {
                    const res = await api.auth.register({
                        username: registerForm.username.trim(),
                        email: registerForm.email.trim(),
                        password: registerForm.password,
                        confirmPassword: registerForm.confirmPassword,
                        language: registerForm.language,
                        currency: registerForm.currency
                    });

                    if (registerForm.avatarFile) {
                        const uploaded = await api.images.upload(registerForm.avatarFile, `${registerForm.username.trim()} avatar`);
                        await api.auth.updatePreferences({
                            language: registerForm.language,
                            currency: registerForm.currency,
                            imageId: uploaded.id
                        });
                    }

                    registerForm.password = "";
                    registerForm.confirmPassword = "";
                    registerForm.avatarFile = null;
                    registerForm.avatarPreview = "";
                    api.notify("success", "Account Created", `Welcome to Cosplabuilder, ${res.user?.username}!`);
                    navigate("/dashboard");
                } catch (err) {
                    registerForm.error = err.message || "Registration failed.";
                    api.notify("error", "Registration Failed", registerForm.error);
                } finally {
                    registerForm.submitting = false;
                }
            }

            async function handleRefreshToken() {
                await api.refreshSession(false);
                if (route.value.name === "dashboard") {
                    await loadDashboard(dashboardTargetUserId.value || null);
                }
            }

            async function handleLogout(revokeAll = false) {
                await api.auth.logout(revokeAll);
                api.notify("info", "Signed Out", "Your JWT and Refresh Token have been revoked.");
                if (["dashboard", "tools", "materials", "apiConsole"].includes(route.value.name)) {
                    navigate("/");
                } else {
                    await loadRouteData();
                }
            }

            async function savePreferences() {
                prefForm.saving = true;
                try {
                    let imageId = null;
                    if (prefForm.avatarFile) {
                        const img = await api.images.upload(prefForm.avatarFile, `${store.user?.username || "user"} avatar`);
                        imageId = img.id;
                    }
                    await api.auth.updatePreferences({
                        language: prefForm.language,
                        currency: prefForm.currency,
                        newPassword: prefForm.newPassword || null,
                        imageId
                    });
                    prefForm.newPassword = "";
                    prefForm.avatarFile = null;
                    prefForm.avatarPreview = "";
                    api.notify("success", "Preferences Saved", "Profile preferences updated and JWT refreshed.");
                    await loadDashboard(dashboardTargetUserId.value || null);
                } catch (err) {
                    api.notify("error", "Update Failed", err.message);
                } finally {
                    prefForm.saving = false;
                }
            }

            async function promoteUser(targetUser) {
                try {
                    const res = await api.admin.promoteUser(targetUser.id);
                    api.notify("success", "Role Updated", res.message || `Promoted ${targetUser.username} to Admin.`);
                    adminUsers.value = await api.admin.getUsers();
                } catch (err) {
                    api.notify("error", "Promotion Failed", err.message);
                }
            }

            // ------------------------------------------------------------------
            // File Input Helpers (with live preview)
            // ------------------------------------------------------------------
            function handleFileSelect(targetObj, fileProp, previewProp, event) {
                const file = event.target?.files?.[0] || null;
                targetObj[fileProp] = file;
                if (targetObj[previewProp]) {
                    URL.revokeObjectURL(targetObj[previewProp]);
                }
                targetObj[previewProp] = file ? URL.createObjectURL(file) : "";
            }

            // ------------------------------------------------------------------
            // Project CRUD Modals
            // ------------------------------------------------------------------
            function openCreateProjectModal() {
                projectModal.mode = "create";
                projectModal.error = "";
                projectModal.imageFile = null;
                projectModal.imagePreview = "";
                projectModal.imageAlt = "";
                projectModal.form = {
                    id: null,
                    name: "",
                    fandom: "",
                    character: "",
                    description: "",
                    progress: 0,
                    creationDate: new Date().toISOString().slice(0, 10),
                    completionDate: "",
                    budget: "",
                    status: store.lookups.projectStatuses?.[0] || "Planned",
                    isPublic: false,
                    imageId: null
                };
                projectModal.open = true;
            }

            async function openEditProjectModal(projId) {
                projectModal.error = "";
                projectModal.imageFile = null;
                projectModal.imageAlt = "";
                try {
                    const p = await api.projects.get(projId);
                    projectModal.mode = "edit";
                    projectModal.imagePreview = p.hypermedia?.imageUrl || "";
                    projectModal.form = {
                        id: p.id,
                        name: p.name || "",
                        fandom: p.fandom || "",
                        character: p.character || "",
                        description: p.description || "",
                        progress: p.progress ?? 0,
                        creationDate: p.creationDate || "",
                        completionDate: p.completionDate || "",
                        budget: p.budget ?? "",
                        status: p.status || "Planned",
                        isPublic: Boolean(p.isPublic),
                        imageId: p.imageId ?? null
                    };
                    projectModal.open = true;
                } catch (err) {
                    api.notify("error", "Load Project Failed", err.message);
                }
            }

            async function saveProjectModal() {
                projectModal.error = "";
                if (!projectModal.form.name.trim()) {
                    projectModal.error = "Project name is required.";
                    return;
                }

                projectModal.saving = true;
                try {
                    let imageId = projectModal.form.imageId;
                    if (projectModal.imageFile) {
                        const uploaded = await api.images.upload(projectModal.imageFile, projectModal.imageAlt || projectModal.form.name);
                        imageId = uploaded.id;
                    }

                    const dto = {
                        name: projectModal.form.name.trim(),
                        fandom: projectModal.form.fandom.trim() || null,
                        character: projectModal.form.character.trim() || null,
                        description: projectModal.form.description.trim() || null,
                        progress: Number(projectModal.form.progress) || 0,
                        creationDate: projectModal.form.creationDate || null,
                        completionDate: projectModal.form.completionDate || null,
                        budget: projectModal.form.budget === "" || projectModal.form.budget === null ? null : Number(projectModal.form.budget),
                        status: projectModal.form.status,
                        isPublic: Boolean(projectModal.form.isPublic),
                        imageId
                    };

                    if (projectModal.mode === "create") {
                        const created = await api.projects.create(dto);
                        api.notify("success", "Project Created", `Created '${created.name}' via POST /api/projects.`);
                        projectModal.open = false;
                        navigate(`/projects/${created.id}/parts`);
                    } else {
                        await api.projects.update(projectModal.form.id, dto);
                        api.notify("success", "Project Updated", `Updated '${dto.name}' via PUT /api/projects/${projectModal.form.id}.`);
                        projectModal.open = false;
                        await loadRouteData();
                    }
                } catch (err) {
                    projectModal.error = err.message;
                } finally {
                    projectModal.saving = false;
                }
            }

            function confirmDeleteProject(proj) {
                deleteModal.title = "Delete Cosplay Project";
                deleteModal.message = `Delete project "${proj.name}" and all of its parts, tasks, and references?`;
                deleteModal.onConfirm = async () => {
                    await api.projects.remove(proj.id);
                    api.notify("success", "Project Deleted", `Project "${proj.name}" was deleted.`);
                    if (route.value.name === "projectDetail") {
                        navigate("/projects");
                    } else {
                        await loadRouteData();
                    }
                };
                deleteModal.open = true;
            }

            // ------------------------------------------------------------------
            // Part CRUD Modals
            // ------------------------------------------------------------------
            function openCreatePartModal(projectId) {
                partModal.mode = "create";
                partModal.error = "";
                partModal.imageFile = null;
                partModal.imagePreview = "";
                partModal.imageAlt = "";
                partModal.form = {
                    id: null,
                    projectId,
                    name: "",
                    description: "",
                    price: 0,
                    time: 0,
                    progress: 0,
                    type: store.lookups.partTypes?.[0] || "Other",
                    imageId: null,
                    linkedMaterialIds: []
                };
                partModal.open = true;
            }

            async function openEditPartModal(projectId, partId) {
                partModal.error = "";
                partModal.imageFile = null;
                partModal.imageAlt = "";
                try {
                    const pt = await api.parts.get(partId, projectId);
                    partModal.mode = "edit";
                    partModal.imagePreview = pt.hypermedia?.imageUrl || "";
                    partModal.form = {
                        id: pt.id,
                        projectId: pt.projectId,
                        name: pt.name || "",
                        description: pt.description || "",
                        price: pt.price ?? 0,
                        time: pt.time ?? 0,
                        progress: pt.progress ?? 0,
                        type: pt.type || "Other",
                        imageId: null,
                        linkedMaterialIds: (pt.materials || []).map((m) => m.id)
                    };
                    partModal.open = true;
                } catch (err) {
                    api.notify("error", "Load Part Failed", err.message);
                }
            }

            async function savePartModal() {
                partModal.error = "";
                if (!partModal.form.name.trim()) {
                    partModal.error = "Part name is required.";
                    return;
                }

                partModal.saving = true;
                try {
                    let imageId = partModal.form.imageId;
                    if (partModal.imageFile) {
                        const img = await api.images.upload(partModal.imageFile, partModal.imageAlt || partModal.form.name);
                        imageId = img.id;
                    }

                    const dto = {
                        projectId: partModal.form.projectId,
                        name: partModal.form.name.trim(),
                        description: partModal.form.description.trim() || null,
                        price: Number(partModal.form.price) || 0,
                        time: Number(partModal.form.time) || 0,
                        progress: Number(partModal.form.progress) || 0,
                        type: partModal.form.type,
                        imageId,
                        linkedMaterialIds: partModal.form.linkedMaterialIds
                    };

                    if (partModal.mode === "create") {
                        await api.parts.create(partModal.form.projectId, dto);
                        api.notify("success", "Part Created", `Added costume part "${dto.name}".`);
                    } else {
                        await api.parts.update(partModal.form.id, dto, partModal.form.projectId);
                        api.notify("success", "Part Updated", `Updated costume part "${dto.name}".`);
                    }
                    partModal.open = false;
                    await loadRouteData();
                } catch (err) {
                    partModal.error = err.message;
                } finally {
                    partModal.saving = false;
                }
            }

            function confirmDeletePart(projectId, part) {
                deleteModal.title = "Delete Costume Part";
                deleteModal.message = `Delete part "${part.name}" and all tasks inside it?`;
                deleteModal.onConfirm = async () => {
                    await api.parts.remove(part.id, projectId);
                    api.notify("success", "Part Deleted", `Part "${part.name}" was deleted.`);
                    if (route.value.name === "partTasks") {
                        navigate(`/projects/${projectId}/parts`);
                    } else {
                        await loadProjectDetail(projectId, partsMeta.page);
                    }
                };
                deleteModal.open = true;
            }

            // ------------------------------------------------------------------
            // Task CRUD Modals
            // ------------------------------------------------------------------
            function openCreateTaskModal(projectId, partId) {
                taskModal.mode = "create";
                taskModal.error = "";
                taskModal.form = {
                    id: null,
                    projectId,
                    partId,
                    name: "",
                    description: "",
                    time: 1.0,
                    type: store.lookups.taskTypes?.[0] || "Make",
                    isCompleted: false,
                    completionDate: ""
                };
                taskModal.open = true;
            }

            async function openEditTaskModal(projectId, partId, taskId) {
                taskModal.error = "";
                try {
                    const t = await api.tasks.get(taskId, projectId, partId);
                    taskModal.mode = "edit";
                    taskModal.form = {
                        id: t.id,
                        projectId: t.projectId,
                        partId: t.partId,
                        name: t.name || "",
                        description: t.description || "",
                        time: t.time ?? 0,
                        type: t.type || "Make",
                        isCompleted: Boolean(t.isCompleted),
                        completionDate: t.completionDate || ""
                    };
                    taskModal.open = true;
                } catch (err) {
                    api.notify("error", "Load Task Failed", err.message);
                }
            }

            async function saveTaskModal() {
                taskModal.error = "";
                if (!taskModal.form.name.trim()) {
                    taskModal.error = "Task name is required.";
                    return;
                }

                taskModal.saving = true;
                try {
                    let completionDate = null;
                    if (taskModal.form.isCompleted) {
                        completionDate = taskModal.form.completionDate || new Date().toISOString().slice(0, 10);
                    }

                    const dto = {
                        partId: taskModal.form.partId,
                        name: taskModal.form.name.trim(),
                        description: taskModal.form.description.trim() || null,
                        time: Number(taskModal.form.time) || 0,
                        type: taskModal.form.type,
                        completionDate
                    };

                    if (taskModal.mode === "create") {
                        await api.tasks.create(taskModal.form.projectId, taskModal.form.partId, dto);
                        api.notify("success", "Task Created", `Added build task "${dto.name}".`);
                    } else {
                        await api.tasks.update(taskModal.form.id, dto, taskModal.form.projectId, taskModal.form.partId);
                        api.notify("success", "Task Updated", `Updated task "${dto.name}".`);
                    }
                    taskModal.open = false;
                    await loadPartTasks(taskModal.form.projectId, taskModal.form.partId, tasksMeta.page);
                } catch (err) {
                    taskModal.error = err.message;
                } finally {
                    taskModal.saving = false;
                }
            }

            async function toggleTaskCompletion(projectId, partId, task) {
                try {
                    const nextCompleted = !task.isCompleted;
                    await api.tasks.update(task.id, {
                        partId,
                        name: task.name,
                        description: task.description,
                        time: task.time,
                        type: task.type,
                        completionDate: nextCompleted ? new Date().toISOString().slice(0, 10) : null
                    }, projectId, partId);
                    api.notify("success", nextCompleted ? "Task Completed" : "Task Reopened", `"${task.name}" updated.`);
                    await loadPartTasks(projectId, partId, tasksMeta.page);
                } catch (err) {
                    api.notify("error", "Task Update Failed", err.message);
                }
            }

            function confirmDeleteTask(projectId, partId, task) {
                deleteModal.title = "Delete Build Task";
                deleteModal.message = `Delete build task "${task.name}"?`;
                deleteModal.onConfirm = async () => {
                    await api.tasks.remove(task.id, projectId, partId);
                    api.notify("success", "Task Deleted", `Task "${task.name}" removed.`);
                    await loadPartTasks(projectId, partId, tasksMeta.page);
                };
                deleteModal.open = true;
            }

            // ------------------------------------------------------------------
            // Tool CRUD Modals
            // ------------------------------------------------------------------
            function openCreateToolModal() {
                toolModal.mode = "create";
                toolModal.error = "";
                toolModal.imageFile = null;
                toolModal.imagePreview = "";
                toolModal.imageAlt = "";
                toolModal.form = {
                    id: null,
                    name: "",
                    description: "",
                    price: 0,
                    toolType: store.lookups.toolTypes?.[0] || "Other",
                    imageId: null
                };
                toolModal.open = true;
            }

            async function openEditToolModal(toolId) {
                toolModal.error = "";
                toolModal.imageFile = null;
                toolModal.imageAlt = "";
                try {
                    const t = await api.tools.get(toolId);
                    toolModal.mode = "edit";
                    toolModal.imagePreview = t.imageUrl || "";
                    toolModal.form = {
                        id: t.id,
                        name: t.name || "",
                        description: t.description || "",
                        price: t.price ?? 0,
                        toolType: t.toolType || "Other",
                        imageId: t.imageId ?? null
                    };
                    toolModal.open = true;
                } catch (err) {
                    api.notify("error", "Load Tool Failed", err.message);
                }
            }

            async function saveToolModal() {
                toolModal.error = "";
                if (!toolModal.form.name.trim()) {
                    toolModal.error = "Tool name is required.";
                    return;
                }

                toolModal.saving = true;
                try {
                    let imageId = toolModal.form.imageId;
                    if (toolModal.imageFile) {
                        const img = await api.images.upload(toolModal.imageFile, toolModal.imageAlt || toolModal.form.name);
                        imageId = img.id;
                    }

                    const dto = {
                        name: toolModal.form.name.trim(),
                        description: toolModal.form.description.trim() || null,
                        price: Number(toolModal.form.price) || 0,
                        toolType: toolModal.form.toolType,
                        imageId
                    };

                    if (toolModal.mode === "create") {
                        await api.tools.create(dto);
                        api.notify("success", "Tool Added", `Added tool "${dto.name}".`);
                    } else {
                        await api.tools.update(toolModal.form.id, dto);
                        api.notify("success", "Tool Updated", `Updated tool "${dto.name}".`);
                    }
                    toolModal.open = false;
                    await loadTools();
                } catch (err) {
                    toolModal.error = err.message;
                } finally {
                    toolModal.saving = false;
                }
            }

            function confirmDeleteTool(tool) {
                deleteModal.title = "Delete Workshop Tool";
                deleteModal.message = `Delete tool "${tool.name}" from your workshop inventory?`;
                deleteModal.onConfirm = async () => {
                    await api.tools.remove(tool.id);
                    api.notify("success", "Tool Deleted", `Tool "${tool.name}" was removed.`);
                    await loadTools();
                };
                deleteModal.open = true;
            }

            // ------------------------------------------------------------------
            // Material CRUD Modals
            // ------------------------------------------------------------------
            function openCreateMaterialModal() {
                materialModal.mode = "create";
                materialModal.error = "";
                materialModal.imageFile = null;
                materialModal.imagePreview = "";
                materialModal.imageAlt = "";
                materialModal.form = {
                    id: null,
                    name: "",
                    description: "",
                    price: 0,
                    amount: 1,
                    source: "",
                    buyDate: new Date().toISOString().slice(0, 10),
                    materialType: store.lookups.materialTypes?.[0] || "Other",
                    imageId: null
                };
                materialModal.open = true;
            }

            async function openEditMaterialModal(matId) {
                materialModal.error = "";
                materialModal.imageFile = null;
                materialModal.imageAlt = "";
                try {
                    const m = await api.materials.get(matId);
                    materialModal.mode = "edit";
                    materialModal.imagePreview = m.imageUrl || "";
                    materialModal.form = {
                        id: m.id,
                        name: m.name || "",
                        description: m.description || "",
                        price: m.price ?? 0,
                        amount: m.amount ?? 1,
                        source: m.source || "",
                        buyDate: m.buyDate || "",
                        materialType: m.materialType || "Other",
                        imageId: m.imageId ?? null
                    };
                    materialModal.open = true;
                } catch (err) {
                    api.notify("error", "Load Material Failed", err.message);
                }
            }

            async function saveMaterialModal() {
                materialModal.error = "";
                if (!materialModal.form.name.trim()) {
                    materialModal.error = "Material name is required.";
                    return;
                }

                materialModal.saving = true;
                try {
                    let imageId = materialModal.form.imageId;
                    if (materialModal.imageFile) {
                        const img = await api.images.upload(materialModal.imageFile, materialModal.imageAlt || materialModal.form.name);
                        imageId = img.id;
                    }

                    const dto = {
                        name: materialModal.form.name.trim(),
                        description: materialModal.form.description.trim() || null,
                        price: Number(materialModal.form.price) || 0,
                        amount: Number(materialModal.form.amount) || 0,
                        source: materialModal.form.source.trim() || null,
                        buyDate: materialModal.form.buyDate || null,
                        materialType: materialModal.form.materialType,
                        imageId
                    };

                    if (materialModal.mode === "create") {
                        await api.materials.create(dto);
                        api.notify("success", "Material Added", `Added material "${dto.name}".`);
                    } else {
                        await api.materials.update(materialModal.form.id, dto);
                        api.notify("success", "Material Updated", `Updated material "${dto.name}".`);
                    }
                    materialModal.open = false;
                    await loadMaterials();
                } catch (err) {
                    materialModal.error = err.message;
                } finally {
                    materialModal.saving = false;
                }
            }

            function confirmDeleteMaterial(mat) {
                deleteModal.title = "Delete Material";
                deleteModal.message = `Delete material "${mat.name}" from your inventory?`;
                deleteModal.onConfirm = async () => {
                    await api.materials.remove(mat.id);
                    api.notify("success", "Material Deleted", `Material "${mat.name}" was removed.`);
                    await loadMaterials();
                };
                deleteModal.open = true;
            }

            // ------------------------------------------------------------------
            // Reference & Lookup Modals
            // ------------------------------------------------------------------
            function openCreateRefModal(projectId) {
                refModal.error = "";
                refModal.imageFile = null;
                refModal.imagePreview = "";
                refModal.imageAlt = "";
                refModal.form = {
                    projectId,
                    name: "",
                    link: "",
                    type: store.lookups.referenceTypes?.[0] || "Other"
                };
                refModal.open = true;
            }

            async function saveRefModal() {
                refModal.error = "";
                if (!refModal.form.name.trim()) {
                    refModal.error = "Reference title is required.";
                    return;
                }
                refModal.saving = true;
                try {
                    let imageId = null;
                    if (refModal.imageFile) {
                        const img = await api.images.upload(refModal.imageFile, refModal.imageAlt || refModal.form.name);
                        imageId = img.id;
                    }
                    await api.references.create(refModal.form.projectId, {
                        projectId: refModal.form.projectId,
                        name: refModal.form.name.trim(),
                        link: refModal.form.link.trim() || null,
                        type: refModal.form.type,
                        imageId
                    });
                    api.notify("success", "Reference Added", `Added reference "${refModal.form.name}".`);
                    refModal.open = false;
                    await loadProjectDetail(refModal.form.projectId, partsMeta.page);
                } catch (err) {
                    refModal.error = err.message;
                } finally {
                    refModal.saving = false;
                }
            }

            function confirmDeleteReference(projectId, reference) {
                deleteModal.title = "Delete Reference";
                deleteModal.message = `Delete reference "${reference.name}" from this project?`;
                deleteModal.onConfirm = async () => {
                    await api.references.remove(projectId, reference.id);
                    api.notify("success", "Reference Deleted", `Removed "${reference.name}".`);
                    await loadProjectDetail(projectId, partsMeta.page);
                };
                deleteModal.open = true;
            }

            function openLookupModal() {
                lookupModal.error = "";
                lookupModal.category = "tasktype";
                lookupModal.name = "";
                lookupModal.open = true;
            }

            async function saveLookupModal() {
                lookupModal.error = "";
                if (!lookupModal.name.trim()) {
                    lookupModal.error = "Category value name is required.";
                    return;
                }
                lookupModal.saving = true;
                try {
                    await api.lookups.add(lookupModal.category, lookupModal.name.trim());
                    await api.loadLookups();
                    api.notify("success", "Lookup Added", `Added '${lookupModal.name.trim()}' to ${lookupModal.category}.`);
                    lookupModal.open = false;
                } catch (err) {
                    lookupModal.error = err.message;
                } finally {
                    lookupModal.saving = false;
                }
            }

            async function executeDeleteConfirmed() {
                if (!deleteModal.onConfirm) return;
                deleteModal.deleting = true;
                try {
                    await deleteModal.onConfirm();
                    deleteModal.open = false;
                } catch (err) {
                    api.notify("error", "Delete Failed", err.message);
                } finally {
                    deleteModal.deleting = false;
                }
            }

            // ------------------------------------------------------------------
            // API & OAuth Console Actions
            // ------------------------------------------------------------------
            async function runConsolePreset(method, url, body = "", useIfNoneMatch = false) {
                if (!isAdmin.value) {
                    api.notify("error", "403 Forbidden", "Administrator privileges are required to use the API Console.");
                    return;
                }
                consoleState.method = method;
                consoleState.url = url;
                consoleState.body = body;
                await executeConsoleRequest(useIfNoneMatch);
            }

            async function executeConsoleRequest(useIfNoneMatch = false) {
                if (!isAdmin.value) {
                    api.notify("error", "403 Forbidden", "Administrator privileges are required to use the API Console.");
                    return;
                }
                consoleState.running = true;
                consoleState.output = `Sending ${consoleState.method} ${consoleState.url} ...`;
                try {
                    const res = await api.oauth.rawRequest(
                        consoleState.method,
                        consoleState.url,
                        consoleState.body,
                        useIfNoneMatch
                    );
                    const headers = [
                        `HTTP Status: ${res.status} ${res.statusText}`,
                        res.etag ? `ETag: ${res.etag}` : null,
                        res.locationHeader ? `Location: ${res.locationHeader}` : null
                    ].filter(Boolean).join(" | ");
                    consoleState.output = `${headers}\n\n${res.body || "(Empty body for 204/302/304)"}`;
                } catch (err) {
                    consoleState.output = `Error: ${err?.message || err}`;
                } finally {
                    consoleState.running = false;
                }
            }

            onMounted(async () => {
                window.addEventListener("popstate", handlePopState);
                window.addEventListener("keydown", handleKeyDown);
                await Promise.all([api.hydrateSession(), api.loadLookups()]);
                await loadRouteData();
            });

            onUnmounted(() => {
                window.removeEventListener("popstate", handlePopState);
                window.removeEventListener("keydown", handleKeyDown);
            });

            return {
                store,
                route,
                mobileMenuOpen,
                isAuth,
                isAdmin,
                roleLabel,
                roleBadgeClass,
                navigate,
                canManage,
                statusBadgeClass,
                onImgError,
                resolveAvatar,
                homeLoading,
                homeProjects,
                homeStats,
                projectsLoading,
                projectsList,
                projectsMeta,
                projectFilters,
                loadProjects,
                detailLoading,
                currentProject,
                projectParts,
                partsMeta,
                partFilters,
                ownedMaterials,
                loadProjectDetail,
                tasksLoading,
                currentPart,
                partTasks,
                tasksMeta,
                taskFilters,
                loadPartTasks,
                toolsLoading,
                toolsList,
                toolFilters,
                loadTools,
                materialsLoading,
                materialsList,
                materialFilters,
                loadMaterials,
                dashboardLoading,
                dashboardData,
                dashboardTargetUserId,
                adminUsers,
                revokeAllOnLogout,
                prefForm,
                loadDashboard,
                savePreferences,
                promoteUser,
                loginForm,
                submitLogin,
                submitExternalLogin,
                registerForm,
                submitRegister,
                handleRefreshToken,
                handleLogout,
                consoleState,
                runConsolePreset,
                executeConsoleRequest,
                projectModal,
                openCreateProjectModal,
                openEditProjectModal,
                saveProjectModal,
                confirmDeleteProject,
                partModal,
                openCreatePartModal,
                openEditPartModal,
                savePartModal,
                confirmDeletePart,
                taskModal,
                openCreateTaskModal,
                openEditTaskModal,
                saveTaskModal,
                toggleTaskCompletion,
                confirmDeleteTask,
                toolModal,
                openCreateToolModal,
                openEditToolModal,
                saveToolModal,
                confirmDeleteTool,
                materialModal,
                openCreateMaterialModal,
                openEditMaterialModal,
                saveMaterialModal,
                confirmDeleteMaterial,
                refModal,
                openCreateRefModal,
                saveRefModal,
                confirmDeleteReference,
                lookupModal,
                openLookupModal,
                saveLookupModal,
                deleteModal,
                executeDeleteConfirmed,
                closeAllModals,
                handleFileSelect,
                dismissToast: api.dismissToast
            };
        },
        template: `
<div class="cb-app-shell">
    <div v-if="store.pendingRequests > 0" class="cb-loading-bar" aria-hidden="true"></div>

    <!-- Header & Responsive Navigation -->
    <header class="cb-header">
        <div class="cb-nav-container">
            <a class="cb-brand" href="/" @click.prevent="navigate('/')">
                <span class="cb-brand-accent"><cb-icon name="icon-sword" /></span>
                <span>Cosplabuilder</span>
            </a>

            <button
                type="button"
                class="cb-hamburger"
                :class="{ 'is-open': mobileMenuOpen }"
                :aria-expanded="mobileMenuOpen ? 'true' : 'false'"
                aria-label="Toggle navigation menu"
                @click="mobileMenuOpen = !mobileMenuOpen">
                <span></span><span></span><span></span>
            </button>

            <nav class="cb-nav-drawer" :class="{ 'is-open': mobileMenuOpen }">
                <ul class="cb-nav-links">
                    <li>
                        <a class="cb-nav-link" :class="{ 'cb-nav-link-active': route.name === 'home' }" href="/" @click.prevent="navigate('/')">
                            <cb-icon name="icon-home" /><span>Home</span>
                        </a>
                    </li>
                    <li>
                        <a class="cb-nav-link" :class="{ 'cb-nav-link-active': ['projects','projectDetail','partTasks'].includes(route.name) }" href="/projects" @click.prevent="navigate('/projects')">
                            <cb-icon name="icon-folder" /><span>Projects</span>
                        </a>
                    </li>
                    <li v-if="isAuth">
                        <a class="cb-nav-link" :class="{ 'cb-nav-link-active': route.name === 'tools' }" href="/tools" @click.prevent="navigate('/tools')">
                            <cb-icon name="icon-wrench" /><span>Tools</span>
                        </a>
                    </li>
                    <li v-if="isAuth">
                        <a class="cb-nav-link" :class="{ 'cb-nav-link-active': route.name === 'materials' }" href="/materials" @click.prevent="navigate('/materials')">
                            <cb-icon name="icon-layers" /><span>Materials</span>
                        </a>
                    </li>
                    <li v-if="isAuth">
                        <a class="cb-nav-link" :class="{ 'cb-nav-link-active': route.name === 'dashboard' }" href="/dashboard" @click.prevent="navigate('/dashboard')">
                            <cb-icon name="icon-dashboard" /><span>Dashboard</span>
                        </a>
                    </li>
                    <li v-if="isAdmin">
                        <a class="cb-nav-link" :class="{ 'cb-nav-link-active': route.name === 'apiConsole' }" href="/api-console" @click.prevent="navigate('/api-console')">
                            <cb-icon name="icon-terminal" /><span>API Console</span>
                        </a>
                    </li>
                </ul>

                <div class="cb-auth-bar">
                    <span :class="roleBadgeClass">
                        <cb-icon name="icon-shield" cls="cb-icon cb-icon-sm" />
                        <span>{{ roleLabel }}</span>
                    </span>

                    <template v-if="isAuth">
                        <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" title="Rotate Refresh Token & Renew JWT" @click="handleRefreshToken">
                            <cb-icon name="icon-refresh" cls="cb-icon cb-icon-sm" />
                            <span>Refresh</span>
                        </button>
                        <a class="cb-btn cb-btn-outline cb-btn-sm" href="/dashboard" @click.prevent="navigate('/dashboard')">
                            <img class="cb-avatar-sm" :src="resolveAvatar(store.user?.avatarUrl)" :alt="store.user?.username" @error="onImgError" />
                            <span>{{ store.user?.username }}</span>
                        </a>
                        <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="handleLogout(false)">
                            <cb-icon name="icon-logout" cls="cb-icon cb-icon-sm" />
                            <span>Sign Out</span>
                        </button>
                    </template>
                    <template v-else>
                        <a class="cb-btn cb-btn-outline cb-btn-sm" href="/login" @click.prevent="navigate('/login')">
                            <cb-icon name="icon-login" cls="cb-icon cb-icon-sm" />
                            <span>Sign In</span>
                        </a>
                        <a class="cb-btn cb-btn-primary cb-btn-sm" href="/register" @click.prevent="navigate('/register')">
                            <cb-icon name="icon-register" cls="cb-icon cb-icon-sm" />
                            <span>Register</span>
                        </a>
                    </template>
                </div>
            </nav>
        </div>
    </header>

    <!-- Main View Content -->
    <main class="cb-main">
        <div v-if="!store.initialized" class="cb-page-loader">
            <div class="cb-spinner"></div>
            <div>Initializing Cosplabuilder workspace...</div>
        </div>

        <!-- VIEW: HOME -->
        <section v-else-if="route.name === 'home'" class="cb-fade-up">
            <section class="cb-hero">
                <h1 class="cb-hero-title">Cosplabuilder &mdash; Cosplay Workshop &amp; Build Planner</h1>
                <p class="cb-hero-subtitle">
                    Organize your costume builds from concept to convention. Break down cosplay projects into individual costume parts,
                    track crafting tasks and hours, and manage your workshop tools and materials.
                </p>
                <div class="cb-hero-actions">
                    <a class="cb-btn cb-btn-primary" href="/projects" @click.prevent="navigate('/projects')">
                        <cb-icon name="icon-folder" /><span>Browse Projects</span>
                    </a>
                    <template v-if="isAuth">
                        <a class="cb-btn cb-btn-secondary" href="/dashboard" @click.prevent="navigate('/dashboard')">
                            <cb-icon name="icon-dashboard" /><span>Open Dashboard</span>
                        </a>
                        <a class="cb-btn cb-btn-outline" href="/tools" @click.prevent="navigate('/tools')">
                            <cb-icon name="icon-wrench" /><span>Tools</span>
                        </a>
                        <a class="cb-btn cb-btn-outline" href="/materials" @click.prevent="navigate('/materials')">
                            <cb-icon name="icon-layers" /><span>Materials</span>
                        </a>
                    </template>
                    <template v-else>
                        <a class="cb-btn cb-btn-secondary" href="/login" @click.prevent="navigate('/login')">
                            <cb-icon name="icon-login" /><span>Sign In</span>
                        </a>
                        <a class="cb-btn cb-btn-outline" href="/register" @click.prevent="navigate('/register')">
                            <cb-icon name="icon-register" /><span>Create Account</span>
                        </a>
                    </template>
                </div>
            </section>

            <div class="cb-stats-grid">
                <div class="cb-stat-card">
                    <div class="cb-stat-label"><cb-icon name="icon-folder" cls="cb-icon cb-icon-sm" />Visible Projects</div>
                    <div class="cb-stat-value">{{ homeStats.totalProjects }}</div>
                    <div class="cb-stat-sub">Loaded via API</div>
                </div>
                <div class="cb-stat-card">
                    <div class="cb-stat-label"><cb-icon name="icon-puzzle" cls="cb-icon cb-icon-sm" />Featured Parts</div>
                    <div class="cb-stat-value">{{ homeStats.totalParts }}</div>
                    <div class="cb-stat-sub">Across featured builds</div>
                </div>
                <div class="cb-stat-card">
                    <div class="cb-stat-label"><cb-icon name="icon-check-square" cls="cb-icon cb-icon-sm" />Visible Tasks</div>
                    <div class="cb-stat-value">{{ homeStats.totalTasks }}</div>
                    <div class="cb-stat-sub">Tracked fabrication steps</div>
                </div>
            </div>

            <div class="cb-section-header">
                <h2 class="cb-section-title"><cb-icon name="icon-folder" />Featured Cosplay Projects</h2>
                <a class="cb-btn cb-btn-outline cb-btn-sm" href="/projects" @click.prevent="navigate('/projects')">View All Projects &rarr;</a>
            </div>

            <div v-if="homeLoading" class="cb-card-grid">
                <div v-for="n in 3" :key="n" class="cb-skeleton-card">
                    <div class="cb-skeleton-media"></div>
                    <div class="cb-skeleton-line"></div>
                    <div class="cb-skeleton-line short"></div>
                </div>
            </div>

            <div v-else class="cb-card-grid">
                <article v-for="proj in homeProjects" :key="proj.id" class="cb-card">
                    <div class="cb-card-media">
                        <img v-if="proj.hypermedia?.imageUrl" class="cb-card-img" :src="proj.hypermedia.imageUrl" :alt="proj.hypermedia.imageAlt || proj.name" loading="lazy" @error="onImgError" />
                        <div v-else class="cb-card-placeholder">{{ proj.name }}</div>
                    </div>
                    <div class="cb-card-body">
                        <div class="cb-card-meta">
                            <span :class="statusBadgeClass(proj.status)">{{ proj.status }}</span>
                            <span class="cb-badge" :class="proj.isPublic ? 'cb-status-completed' : 'cb-status-planned'">{{ proj.isPublic ? 'Public' : 'Private' }}</span>
                            <span v-if="proj.fandom" class="cb-badge cb-badge-type">{{ proj.fandom }}</span>
                            <span v-if="proj.ownerUsername" class="cb-owner-chip">
                                <img class="cb-avatar-sm" :src="resolveAvatar(proj.ownerAvatarUrl)" :alt="proj.ownerUsername" @error="onImgError" />
                                <span>{{ proj.ownerUsername }}</span>
                            </span>
                        </div>
                        <h3 class="cb-card-title">{{ proj.name }}</h3>
                        <p class="cb-card-desc">{{ proj.description || 'No description provided.' }}</p>
                        <div class="cb-progress-wrap">
                            <div class="cb-progress-header">
                                <span>Progress ({{ proj.partsCount }} parts)</span>
                                <span>{{ proj.progress }}%</span>
                            </div>
                            <div class="cb-progress-track">
                                <div class="cb-progress-fill" :style="{ width: proj.progress + '%' }"></div>
                            </div>
                        </div>
                    </div>
                    <div class="cb-card-footer">
                        <a class="cb-btn cb-btn-primary cb-btn-sm" :href="'/projects/' + proj.id + '/parts'" @click.prevent="navigate('/projects/' + proj.id + '/parts')">
                            <cb-icon name="icon-puzzle" cls="cb-icon cb-icon-sm" /><span>View Parts ({{ proj.partsCount }})</span>
                        </a>
                        <button v-if="canManage(proj.userId)" type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditProjectModal(proj.id)">
                            <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit</span>
                        </button>
                    </div>
                </article>
            </div>
        </section>

        <!-- VIEW: PROJECTS LIST -->
        <section v-else-if="route.name === 'projects'" class="cb-fade-up">
            <div class="cb-breadcrumb">
                <a href="/" @click.prevent="navigate('/')">Home</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <span class="cb-breadcrumb-current">Projects</span>
            </div>

            <div class="cb-section-header">
                <h1 class="cb-section-title"><cb-icon name="icon-folder" />Cosplay Projects ({{ projectsMeta.totalItems }})</h1>
                <button v-if="isAuth" type="button" class="cb-btn cb-btn-primary" @click="openCreateProjectModal">
                    <cb-icon name="icon-plus" /><span>New Cosplay Project</span>
                </button>
                <a v-else class="cb-btn cb-btn-outline cb-btn-sm" href="/login" @click.prevent="navigate('/login')">Sign in to Create Projects</a>
            </div>

            <form class="cb-filter-bar" @submit.prevent="loadProjects(1)">
                <div class="cb-filter-item">
                    <label class="cb-label">Search Name / Fandom / Character</label>
                    <input class="cb-input" type="text" v-model="projectFilters.search" placeholder="Search projects..." />
                </div>
                <div class="cb-filter-item">
                    <label class="cb-label">Filter by Status</label>
                    <select class="cb-select" v-model="projectFilters.status">
                        <option value="">All Statuses</option>
                        <option v-for="s in store.lookups.projectStatuses" :key="s" :value="s">{{ s }}</option>
                    </select>
                </div>
                <div class="cb-filter-item">
                    <label class="cb-label">Sort By</label>
                    <select class="cb-select" v-model="projectFilters.sortBy">
                        <option value="">Newest First</option>
                        <option value="progress_desc">Highest Progress</option>
                        <option value="budget_desc">Highest Budget</option>
                        <option value="name_asc">Name (A-Z)</option>
                    </select>
                </div>
                <div class="cb-filter-item">
                    <label class="cb-label">Page Size</label>
                    <select class="cb-select" v-model.number="projectFilters.pageSize">
                        <option :value="3">3 per page</option>
                        <option :value="6">6 per page</option>
                        <option :value="12">12 per page</option>
                    </select>
                </div>
                <div class="cb-hero-actions">
                    <button type="submit" class="cb-btn cb-btn-primary"><cb-icon name="icon-search" cls="cb-icon cb-icon-sm" /><span>Apply</span></button>
                    <button type="button" class="cb-btn cb-btn-secondary" @click="projectFilters.search=''; projectFilters.status=''; projectFilters.sortBy=''; loadProjects(1)">Reset</button>
                </div>
            </form>

            <div v-if="projectsLoading" class="cb-card-grid">
                <div v-for="n in 6" :key="n" class="cb-skeleton-card">
                    <div class="cb-skeleton-media"></div>
                    <div class="cb-skeleton-line"></div>
                    <div class="cb-skeleton-line short"></div>
                </div>
            </div>

            <div v-else-if="projectsList.length === 0" class="cb-panel">
                <p class="cb-muted">No cosplay projects matched your filters.</p>
            </div>

            <div v-else class="cb-card-grid">
                <article v-for="proj in projectsList" :key="proj.id" class="cb-card">
                    <div class="cb-card-media">
                        <img v-if="proj.hypermedia?.imageUrl" class="cb-card-img" :src="proj.hypermedia.imageUrl" :alt="proj.hypermedia.imageAlt || proj.name" loading="lazy" @error="onImgError" />
                        <div v-else class="cb-card-placeholder">{{ proj.name }}</div>
                    </div>
                    <div class="cb-card-body">
                        <div class="cb-card-meta">
                            <span :class="statusBadgeClass(proj.status)">{{ proj.status }}</span>
                            <span class="cb-badge" :class="proj.isPublic ? 'cb-status-completed' : 'cb-status-planned'">{{ proj.isPublic ? 'Public' : 'Private' }}</span>
                            <span v-if="proj.fandom" class="cb-badge cb-badge-type">{{ proj.fandom }}</span>
                            <span v-if="proj.ownerUsername" class="cb-owner-chip">
                                <img class="cb-avatar-sm" :src="resolveAvatar(proj.ownerAvatarUrl)" :alt="proj.ownerUsername" @error="onImgError" />
                                <span>{{ proj.ownerUsername }}</span>
                            </span>
                            <span v-if="proj.budget !== null && proj.budget !== undefined">Budget: {{ Number(proj.budget).toFixed(2) }}</span>
                        </div>
                        <h2 class="cb-card-title">{{ proj.name }}</h2>
                        <p class="cb-card-desc">{{ proj.description || 'No description.' }}</p>
                        <div class="cb-progress-wrap">
                            <div class="cb-progress-header">
                                <span>Progress ({{ proj.partsCount }} parts)</span>
                                <span>{{ proj.progress }}%</span>
                            </div>
                            <div class="cb-progress-track">
                                <div class="cb-progress-fill" :style="{ width: proj.progress + '%' }"></div>
                            </div>
                        </div>
                    </div>
                    <div class="cb-card-footer">
                        <a class="cb-btn cb-btn-primary cb-btn-sm" :href="'/projects/' + proj.id + '/parts'" @click.prevent="navigate('/projects/' + proj.id + '/parts')">
                            <cb-icon name="icon-puzzle" cls="cb-icon cb-icon-sm" /><span>Parts ({{ proj.partsCount }})</span>
                        </a>
                        <div class="cb-hero-actions">
                            <button v-if="canManage(proj.userId)" type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditProjectModal(proj.id)">
                                <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit</span>
                            </button>
                            <button v-if="canManage(proj.userId)" type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeleteProject(proj)">
                                <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                            </button>
                        </div>
                    </div>
                </article>
            </div>

            <div class="cb-pagination" v-if="projectsMeta.totalPages > 1">
                <button v-for="p in projectsMeta.totalPages" :key="p" type="button" class="cb-page-link" :class="{ 'cb-page-active': p === projectsMeta.page }" @click="loadProjects(p)">
                    Page {{ p }}
                </button>
            </div>
        </section>

        <!-- VIEW: PROJECT DETAIL & PARTS -->
        <section v-else-if="route.name === 'projectDetail'" class="cb-fade-up">
            <div class="cb-breadcrumb">
                <a href="/" @click.prevent="navigate('/')">Home</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <a href="/projects" @click.prevent="navigate('/projects')">Projects</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <span class="cb-breadcrumb-current">{{ currentProject?.name || ('Project #' + route.projectId) }}</span>
            </div>

            <div v-if="detailLoading" class="cb-page-loader"><div class="cb-spinner"></div><div>Loading project details...</div></div>

            <template v-else-if="currentProject">
                <div class="cb-panel">
                    <div class="cb-detail-media">
                        <img v-if="currentProject.hypermedia?.imageUrl" class="cb-detail-banner-img" :src="currentProject.hypermedia.imageUrl" :alt="currentProject.name" @error="onImgError" />
                        <div class="cb-detail-body">
                            <div class="cb-section-header">
                                <div>
                                    <span :class="statusBadgeClass(currentProject.status)">{{ currentProject.status }}</span>
                                    <span class="cb-badge" :class="currentProject.isPublic ? 'cb-status-completed' : 'cb-status-planned'">{{ currentProject.isPublic ? 'Public' : 'Private' }}</span>
                                    <span class="cb-badge cb-badge-type">{{ currentProject.fandom || 'Cosplay' }}</span>
                                    <h1 class="cb-section-title cb-mt-1">{{ currentProject.name }}<span v-if="currentProject.character"> ({{ currentProject.character }})</span></h1>
                                </div>
                                <div class="cb-hero-actions" v-if="canManage(currentProject.userId)">
                                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditProjectModal(currentProject.id)">
                                        <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit Project</span>
                                    </button>
                                    <button type="button" class="cb-btn cb-btn-primary cb-btn-sm" @click="openCreatePartModal(currentProject.id)">
                                        <cb-icon name="icon-plus" cls="cb-icon cb-icon-sm" /><span>Add Costume Part</span>
                                    </button>
                                    <button type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeleteProject(currentProject)">
                                        <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                                    </button>
                                </div>
                            </div>
                            <p class="cb-card-desc">{{ currentProject.description || 'No description provided.' }}</p>
                            <div class="cb-card-meta">
                                <span>Created: {{ currentProject.creationDate }}</span>
                                <span>Budget: {{ currentProject.budget ?? 0 }}</span>
                                <span>Progress: {{ currentProject.progress }}%</span>
                                <span class="cb-owner-chip">
                                    <img class="cb-avatar-sm" :src="resolveAvatar(currentProject.ownerAvatarUrl)" :alt="currentProject.ownerUsername" @error="onImgError" />
                                    <strong>{{ currentProject.ownerUsername || ('User #' + currentProject.userId) }}</strong>
                                </span>
                            </div>
                        </div>
                    </div>
                </div>

                <form class="cb-filter-bar" @submit.prevent="loadProjectDetail(currentProject.id, 1)">
                    <div class="cb-filter-item">
                        <label class="cb-label">Filter Parts by Name/Notes</label>
                        <input class="cb-input" type="text" v-model="partFilters.search" placeholder="Search parts..." />
                    </div>
                    <div class="cb-filter-item">
                        <label class="cb-label">Filter by Part Type</label>
                        <select class="cb-select" v-model="partFilters.type">
                            <option value="">All Part Types</option>
                            <option v-for="pt in store.lookups.partTypes" :key="pt" :value="pt">{{ pt }}</option>
                        </select>
                    </div>
                    <div class="cb-hero-actions">
                        <button type="submit" class="cb-btn cb-btn-primary">Filter Parts</button>
                        <button type="button" class="cb-btn cb-btn-secondary" @click="partFilters.search=''; partFilters.type=''; loadProjectDetail(currentProject.id, 1)">Reset</button>
                    </div>
                </form>

                <div class="cb-card-grid">
                    <article v-for="part in projectParts" :key="part.id" class="cb-card">
                        <div class="cb-card-media">
                            <img v-if="part.hypermedia?.imageUrl" class="cb-card-img" :src="part.hypermedia.imageUrl" :alt="part.name" loading="lazy" @error="onImgError" />
                            <div v-else class="cb-card-placeholder">{{ part.type }}: {{ part.name }}</div>
                        </div>
                        <div class="cb-card-body">
                            <div class="cb-card-meta">
                                <span class="cb-badge cb-badge-type">{{ part.type }}</span>
                                <span>Cost: {{ Number(part.price).toFixed(2) }}</span>
                                <span>Time: {{ Number(part.time).toFixed(1) }} h</span>
                            </div>
                            <h3 class="cb-card-title">{{ part.name }}</h3>
                            <p class="cb-card-desc">{{ part.description || 'No build notes.' }}</p>
                            <div class="cb-tag-list" v-if="part.materials && part.materials.length">
                                <span v-for="mat in part.materials" :key="mat.id" class="cb-badge cb-status-planned">{{ mat.name }}</span>
                            </div>
                            <div class="cb-progress-wrap">
                                <div class="cb-progress-header">
                                    <span>Part Progress ({{ part.tasksCount }} tasks)</span>
                                    <span>{{ part.progress }}%</span>
                                </div>
                                <div class="cb-progress-track">
                                    <div class="cb-progress-fill" :style="{ width: part.progress + '%' }"></div>
                                </div>
                            </div>
                        </div>
                        <div class="cb-card-footer">
                            <a class="cb-btn cb-btn-primary cb-btn-sm" :href="'/projects/' + currentProject.id + '/parts/' + part.id + '/tasks'" @click.prevent="navigate('/projects/' + currentProject.id + '/parts/' + part.id + '/tasks')">
                                <cb-icon name="icon-check-square" cls="cb-icon cb-icon-sm" /><span>Tasks ({{ part.tasksCount }})</span>
                            </a>
                            <div class="cb-hero-actions" v-if="canManage(currentProject.userId)">
                                <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditPartModal(currentProject.id, part.id)">
                                    <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit</span>
                                </button>
                                <button type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeletePart(currentProject.id, part)">
                                    <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                                </button>
                            </div>
                        </div>
                    </article>
                </div>

                <div class="cb-pagination" v-if="partsMeta.totalPages > 1">
                    <button v-for="p in partsMeta.totalPages" :key="p" type="button" class="cb-page-link" :class="{ 'cb-page-active': p === partsMeta.page }" @click="loadProjectDetail(currentProject.id, p)">
                        Page {{ p }}
                    </button>
                </div>

                <!-- Project References Panel -->
                <section class="cb-panel">
                    <div class="cb-section-header">
                        <h2 class="cb-panel-title"><cb-icon name="icon-link" />Reference Links &amp; Images</h2>
                        <button v-if="canManage(currentProject.userId)" type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openCreateRefModal(currentProject.id)">
                            <cb-icon name="icon-plus" cls="cb-icon cb-icon-sm" /><span>Add Reference</span>
                        </button>
                    </div>
                    <div class="cb-table-wrap">
                        <table class="cb-table">
                            <thead>
                                <tr>
                                    <th>Image</th>
                                    <th>Name</th>
                                    <th>Type</th>
                                    <th>External Link</th>
                                    <th>Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="r in (currentProject.references || [])" :key="r.id">
                                    <td>
                                        <a v-if="r.images && r.images.length" :href="r.images[0].filePath" target="_blank" rel="noopener">
                                            <img class="cb-thumb-sm" :src="r.images[0].filePath" :alt="r.images[0].altText || r.name" @error="onImgError" />
                                        </a>
                                        <span v-else class="cb-muted">No image</span>
                                    </td>
                                    <td><strong>{{ r.name }}</strong></td>
                                    <td><span class="cb-badge cb-badge-type">{{ r.type }}</span></td>
                                    <td>
                                        <a v-if="r.link" :href="r.link" target="_blank" rel="noopener">{{ r.link }}</a>
                                        <span v-else class="cb-muted">-</span>
                                    </td>
                                    <td>
                                        <button v-if="canManage(currentProject.userId)" type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeleteReference(currentProject.id, r)">
                                            <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                                        </button>
                                    </td>
                                </tr>
                                <tr v-if="!currentProject.references || currentProject.references.length === 0">
                                    <td colspan="5" class="cb-muted">No references added yet.</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>
            </template>
        </section>

        <!-- VIEW: PART TASKS -->
        <section v-else-if="route.name === 'partTasks'" class="cb-fade-up">
            <div class="cb-breadcrumb">
                <a href="/" @click.prevent="navigate('/')">Home</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <a href="/projects" @click.prevent="navigate('/projects')">Projects</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <a :href="'/projects/' + route.projectId + '/parts'" @click.prevent="navigate('/projects/' + route.projectId + '/parts')">{{ currentProject?.name || ('Project #' + route.projectId) }}</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <span class="cb-breadcrumb-current">{{ currentPart?.name || ('Part #' + route.partId) }}</span>
            </div>

            <div v-if="tasksLoading" class="cb-page-loader"><div class="cb-spinner"></div><div>Loading fabrication tasks...</div></div>

            <template v-else-if="currentProject && currentPart">
                <div class="cb-panel">
                    <div class="cb-detail-media">
                        <img v-if="currentPart.hypermedia?.imageUrl" class="cb-detail-banner-img" :src="currentPart.hypermedia.imageUrl" :alt="currentPart.name" @error="onImgError" />
                        <div class="cb-detail-body">
                            <div class="cb-section-header">
                                <div>
                                    <span class="cb-badge cb-badge-type">{{ currentPart.type }}</span>
                                    <h1 class="cb-section-title cb-mt-1">{{ currentPart.name }} &mdash; Fabrication Tasks</h1>
                                </div>
                                <div class="cb-hero-actions" v-if="canManage(currentProject.userId)">
                                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditPartModal(currentProject.id, currentPart.id)">
                                        <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit Part</span>
                                    </button>
                                    <button type="button" class="cb-btn cb-btn-primary cb-btn-sm" @click="openCreateTaskModal(currentProject.id, currentPart.id)">
                                        <cb-icon name="icon-plus" cls="cb-icon cb-icon-sm" /><span>Add Build Task</span>
                                    </button>
                                </div>
                            </div>
                            <p class="cb-card-desc">{{ currentPart.description || 'No fabrication notes.' }}</p>
                            <div class="cb-card-meta">
                                <span>Cost: <strong>{{ Number(currentPart.price).toFixed(2) }}</strong></span>
                                <span>Time: <strong>{{ Number(currentPart.time).toFixed(1) }} h</strong></span>
                                <span>Progress: <strong>{{ currentPart.progress }}%</strong></span>
                            </div>
                        </div>
                    </div>
                </div>

                <form class="cb-filter-bar" @submit.prevent="loadPartTasks(currentProject.id, currentPart.id, 1)">
                    <div class="cb-filter-item">
                        <label class="cb-label">Search Tasks</label>
                        <input class="cb-input" type="text" v-model="taskFilters.search" placeholder="Search task name..." />
                    </div>
                    <div class="cb-filter-item">
                        <label class="cb-label">Task Type</label>
                        <select class="cb-select" v-model="taskFilters.type">
                            <option value="">All Task Types</option>
                            <option v-for="tt in store.lookups.taskTypes" :key="tt" :value="tt">{{ tt }}</option>
                        </select>
                    </div>
                    <div class="cb-filter-item">
                        <label class="cb-label">State</label>
                        <select class="cb-select" v-model="taskFilters.completed">
                            <option value="">All</option>
                            <option value="false">Pending Only</option>
                            <option value="true">Completed Only</option>
                        </select>
                    </div>
                    <div class="cb-hero-actions">
                        <button type="submit" class="cb-btn cb-btn-primary">Filter Tasks</button>
                        <button type="button" class="cb-btn cb-btn-secondary" @click="taskFilters.search=''; taskFilters.type=''; taskFilters.completed=''; loadPartTasks(currentProject.id, currentPart.id, 1)">Reset</button>
                    </div>
                </form>

                <div class="cb-panel">
                    <div class="cb-table-wrap">
                        <table class="cb-table">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Task &amp; Notes</th>
                                    <th>Type</th>
                                    <th>Hours</th>
                                    <th>Status</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="t in partTasks" :key="t.id">
                                    <td>#{{ t.id }}</td>
                                    <td>
                                        <strong :class="{ 'cb-task-completed': t.isCompleted }">{{ t.name }}</strong>
                                        <div v-if="t.description" class="cb-muted">{{ t.description }}</div>
                                    </td>
                                    <td><span class="cb-badge cb-badge-type">{{ t.type }}</span></td>
                                    <td>{{ Number(t.time).toFixed(1) }} h</td>
                                    <td>
                                        <span class="cb-badge" :class="t.isCompleted ? 'cb-status-completed' : 'cb-status-planned'">
                                            {{ t.isCompleted ? ('Completed ' + (t.completionDate || '')) : 'Pending' }}
                                        </span>
                                    </td>
                                    <td>
                                        <div class="cb-hero-actions" v-if="canManage(currentProject.userId)">
                                            <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="toggleTaskCompletion(currentProject.id, currentPart.id, t)">
                                                {{ t.isCompleted ? 'Reopen' : 'Complete' }}
                                            </button>
                                            <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="openEditTaskModal(currentProject.id, currentPart.id, t.id)">
                                                <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit</span>
                                            </button>
                                            <button type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeleteTask(currentProject.id, currentPart.id, t)">
                                                <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                                <tr v-if="partTasks.length === 0">
                                    <td colspan="6" class="cb-muted">No build tasks found.</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <div class="cb-pagination" v-if="tasksMeta.totalPages > 1">
                    <button v-for="p in tasksMeta.totalPages" :key="p" type="button" class="cb-page-link" :class="{ 'cb-page-active': p === tasksMeta.page }" @click="loadPartTasks(currentProject.id, currentPart.id, p)">
                        Page {{ p }}
                    </button>
                </div>
            </template>
        </section>

        <!-- VIEW: TOOLS INVENTORY -->
        <section v-else-if="route.name === 'tools'" class="cb-fade-up">
            <div class="cb-breadcrumb">
                <a href="/" @click.prevent="navigate('/')">Home</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <span class="cb-breadcrumb-current">Tools Inventory</span>
            </div>

            <div v-if="!isAuth" class="cb-panel">
                <h1 class="cb-panel-title">Authentication Required</h1>
                <p class="cb-muted">Sign in to view and manage your personal workshop tools.</p>
                <a class="cb-btn cb-btn-primary" href="/login" @click.prevent="navigate('/login')">Sign In</a>
            </div>

            <template v-else>
                <div class="cb-section-header">
                    <h1 class="cb-section-title"><cb-icon name="icon-wrench" />Workshop Tools ({{ toolsList.length }})</h1>
                    <div class="cb-hero-actions">
                        <button type="button" class="cb-btn cb-btn-primary" @click="openCreateToolModal">
                            <cb-icon name="icon-plus" /><span>Add Tool</span>
                        </button>
                        <a class="cb-btn cb-btn-outline cb-btn-sm" href="/materials" @click.prevent="navigate('/materials')">Materials &rarr;</a>
                    </div>
                </div>

                <form class="cb-filter-bar" @submit.prevent="loadTools">
                    <div class="cb-filter-item">
                        <label class="cb-label">Search Tools</label>
                        <input class="cb-input" type="text" v-model="toolFilters.search" placeholder="Search tool name..." />
                    </div>
                    <div class="cb-filter-item">
                        <label class="cb-label">Tool Type</label>
                        <select class="cb-select" v-model="toolFilters.type">
                            <option value="">All Tool Types</option>
                            <option v-for="tt in store.lookups.toolTypes" :key="tt" :value="tt">{{ tt }}</option>
                        </select>
                    </div>
                    <div class="cb-hero-actions">
                        <button type="submit" class="cb-btn cb-btn-primary">Filter Tools</button>
                        <button type="button" class="cb-btn cb-btn-secondary" @click="toolFilters.search=''; toolFilters.type=''; loadTools()">Reset</button>
                    </div>
                </form>

                <div v-if="toolsLoading" class="cb-card-grid">
                    <div v-for="n in 3" :key="n" class="cb-skeleton-card"><div class="cb-skeleton-media"></div><div class="cb-skeleton-line"></div></div>
                </div>

                <div v-else class="cb-card-grid">
                    <article v-for="tl in toolsList" :key="tl.id" class="cb-card">
                        <div class="cb-card-media">
                            <img v-if="tl.imageUrl" class="cb-card-img" :src="tl.imageUrl" :alt="tl.imageAlt || tl.name" loading="lazy" @error="onImgError" />
                            <div v-else class="cb-card-placeholder">{{ tl.toolType }}: {{ tl.name }}</div>
                        </div>
                        <div class="cb-card-body">
                            <div class="cb-card-meta">
                                <span class="cb-badge cb-badge-type">{{ tl.toolType }}</span>
                                <span>Price: {{ Number(tl.price).toFixed(2) }}</span>
                            </div>
                            <h2 class="cb-card-title">{{ tl.name }}</h2>
                            <p class="cb-card-desc">{{ tl.description || 'No description provided.' }}</p>
                        </div>
                        <div class="cb-card-footer">
                            <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditToolModal(tl.id)">
                                <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit</span>
                            </button>
                            <button type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeleteTool(tl)">
                                <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                            </button>
                        </div>
                    </article>
                </div>
            </template>
        </section>

        <!-- VIEW: MATERIALS INVENTORY -->
        <section v-else-if="route.name === 'materials'" class="cb-fade-up">
            <div class="cb-breadcrumb">
                <a href="/" @click.prevent="navigate('/')">Home</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <span class="cb-breadcrumb-current">Materials Inventory</span>
            </div>

            <div v-if="!isAuth" class="cb-panel">
                <h1 class="cb-panel-title">Authentication Required</h1>
                <p class="cb-muted">Sign in to manage your cosplay fabrics and materials.</p>
                <a class="cb-btn cb-btn-primary" href="/login" @click.prevent="navigate('/login')">Sign In</a>
            </div>

            <template v-else>
                <div class="cb-section-header">
                    <h1 class="cb-section-title"><cb-icon name="icon-layers" />Cosplay Materials ({{ materialsList.length }})</h1>
                    <div class="cb-hero-actions">
                        <button type="button" class="cb-btn cb-btn-primary" @click="openCreateMaterialModal">
                            <cb-icon name="icon-plus" /><span>Add Material</span>
                        </button>
                        <a class="cb-btn cb-btn-outline cb-btn-sm" href="/tools" @click.prevent="navigate('/tools')">&larr; Tools</a>
                    </div>
                </div>

                <form class="cb-filter-bar" @submit.prevent="loadMaterials">
                    <div class="cb-filter-item">
                        <label class="cb-label">Search Materials</label>
                        <input class="cb-input" type="text" v-model="materialFilters.search" placeholder="Search material name or supplier..." />
                    </div>
                    <div class="cb-filter-item">
                        <label class="cb-label">Material Type</label>
                        <select class="cb-select" v-model="materialFilters.type">
                            <option value="">All Material Types</option>
                            <option v-for="mt in store.lookups.materialTypes" :key="mt" :value="mt">{{ mt }}</option>
                        </select>
                    </div>
                    <div class="cb-hero-actions">
                        <button type="submit" class="cb-btn cb-btn-primary">Filter Materials</button>
                        <button type="button" class="cb-btn cb-btn-secondary" @click="materialFilters.search=''; materialFilters.type=''; loadMaterials()">Reset</button>
                    </div>
                </form>

                <div v-if="materialsLoading" class="cb-card-grid">
                    <div v-for="n in 3" :key="n" class="cb-skeleton-card"><div class="cb-skeleton-media"></div><div class="cb-skeleton-line"></div></div>
                </div>

                <div v-else class="cb-card-grid">
                    <article v-for="m in materialsList" :key="m.id" class="cb-card">
                        <div class="cb-card-media">
                            <img v-if="m.imageUrl" class="cb-card-img" :src="m.imageUrl" :alt="m.imageAlt || m.name" loading="lazy" @error="onImgError" />
                            <div v-else class="cb-card-placeholder">{{ m.materialType }}: {{ m.name }}</div>
                        </div>
                        <div class="cb-card-body">
                            <div class="cb-card-meta">
                                <span class="cb-badge cb-badge-type">{{ m.materialType }}</span>
                                <span>Qty: {{ m.amount }}</span>
                                <span>Price: {{ Number(m.price).toFixed(2) }}</span>
                                <span v-if="m.buyDate">Bought: {{ m.buyDate }}</span>
                            </div>
                            <h2 class="cb-card-title">{{ m.name }}</h2>
                            <p class="cb-card-desc">{{ m.description || 'No description provided.' }}</p>
                            <div v-if="m.source" class="cb-muted">Supplier: {{ m.source }}</div>
                        </div>
                        <div class="cb-card-footer">
                            <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="openEditMaterialModal(m.id)">
                                <cb-icon name="icon-edit" cls="cb-icon cb-icon-sm" /><span>Edit</span>
                            </button>
                            <button type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="confirmDeleteMaterial(m)">
                                <cb-icon name="icon-trash" cls="cb-icon cb-icon-sm" /><span>Delete</span>
                            </button>
                        </div>
                    </article>
                </div>
            </template>
        </section>

        <!-- VIEW: DASHBOARD & PROFILE & OAUTH SESSION -->
        <section v-else-if="route.name === 'dashboard'" class="cb-fade-up">
            <div v-if="!isAuth" class="cb-panel">
                <h1 class="cb-panel-title">Sign In Required</h1>
                <p class="cb-muted">Please sign in to inspect your workshop dashboard, OAuth 2.0 JWT session, and preferences.</p>
                <a class="cb-btn cb-btn-primary" href="/login" @click.prevent="navigate('/login')">Sign In</a>
            </div>

            <div v-else-if="dashboardLoading" class="cb-page-loader"><div class="cb-spinner"></div><div>Loading dashboard metrics...</div></div>

            <template v-else-if="dashboardData">
                <div class="cb-panel">
                    <div class="cb-profile-header">
                        <img class="cb-avatar-lg" :src="resolveAvatar(dashboardData.user?.avatarUrl)" :alt="dashboardData.user?.username" @error="onImgError" />
                        <div style="flex:1; min-width:220px;">
                            <h1 class="cb-section-title">{{ dashboardData.user?.username }} &mdash; Workshop Dashboard</h1>
                            <p class="cb-muted">
                                Role: <strong>{{ dashboardData.user?.role }}</strong> &middot;
                                Language: <strong>{{ dashboardData.user?.language }}</strong> &middot;
                                Currency: <strong>{{ dashboardData.user?.currency }}</strong>
                            </p>
                        </div>
                        <div v-if="isAdmin && adminUsers.length > 0" class="cb-form-group" style="min-width:220px; margin:0;">
                            <label class="cb-label">Admin: Inspect User Dashboard</label>
                            <select class="cb-select" v-model="dashboardTargetUserId" @change="loadDashboard(dashboardTargetUserId)">
                                <option value="">My Dashboard</option>
                                <option v-for="u in adminUsers" :key="u.id" :value="u.id">#{{ u.id }} {{ u.username }} ({{ u.role }})</option>
                            </select>
                        </div>
                    </div>
                </div>

                <!-- OAuth 2.0 & JWT Session Management Card -->
                <section class="cb-panel">
                    <div class="cb-section-header" style="margin-top:0;">
                        <h2 class="cb-panel-title"><cb-icon name="icon-shield" />OAuth 2.0 &amp; JWT Active Session</h2>
                        <div class="cb-hero-actions">
                            <button type="button" class="cb-btn cb-btn-primary cb-btn-sm" @click="handleRefreshToken">
                                <cb-icon name="icon-refresh" cls="cb-icon cb-icon-sm" /><span>Refresh Access Token</span>
                            </button>
                            <button type="button" class="cb-btn cb-btn-danger cb-btn-sm" @click="handleLogout(revokeAllOnLogout)">
                                <cb-icon name="icon-logout" cls="cb-icon cb-icon-sm" /><span>Revoke &amp; Sign Out</span>
                            </button>
                        </div>
                    </div>
                    <div class="cb-token-box">
                        <div><strong>JTI:</strong> <code>{{ store.tokenInfo?.jti || 'cookie-session' }}</code> &middot; <strong>Client:</strong> <code>{{ store.tokenInfo?.clientId || 'cosplabuilder-web' }}</code> &middot; <strong>Provider:</strong> <code>{{ store.tokenInfo?.authProvider || 'local' }}</code></div>
                        <div><strong>Expires (UTC):</strong> <code>{{ store.tokenInfo?.expiresAtUtc || 'Short-lived (15 min)' }}</code></div>
                        <div class="cb-tag-list">
                            <strong>Scopes:</strong>
                            <span v-for="sc in (store.tokenInfo?.scopes || [])" :key="sc" class="cb-badge cb-badge-type">{{ sc }}</span>
                        </div>
                        <label class="cb-checkbox-item">
                            <input type="checkbox" v-model="revokeAllOnLogout" />
                            <span>Revoke all active refresh token families across all devices on sign out</span>
                        </label>
                    </div>
                </section>

                <div class="cb-stats-grid">
                    <div class="cb-stat-card">
                        <div class="cb-stat-label">Total Projects</div>
                        <div class="cb-stat-value">{{ dashboardData.metrics?.totalProjects }}</div>
                        <div class="cb-stat-sub">{{ dashboardData.metrics?.activeProjects }} active &middot; {{ dashboardData.metrics?.completedProjects }} done</div>
                    </div>
                    <div class="cb-stat-card">
                        <div class="cb-stat-label">Parts &amp; Tasks</div>
                        <div class="cb-stat-value">{{ dashboardData.metrics?.totalParts }} / {{ dashboardData.metrics?.totalTasks }}</div>
                        <div class="cb-stat-sub">{{ dashboardData.metrics?.completedTasks }} tasks completed</div>
                    </div>
                    <div class="cb-stat-card">
                        <div class="cb-stat-label">Planned Budgets</div>
                        <div class="cb-stat-value">{{ Number(dashboardData.metrics?.totalPlannedBudget || 0).toFixed(2) }} {{ dashboardData.user?.currency }}</div>
                        <div class="cb-stat-sub">Parts Spend: {{ Number(dashboardData.metrics?.totalPartsSpend || 0).toFixed(2) }}</div>
                    </div>
                    <div class="cb-stat-card">
                        <div class="cb-stat-label">Tools &amp; Materials</div>
                        <div class="cb-stat-value">{{ (dashboardData.tools || []).length }} / {{ dashboardData.materialsCount }}</div>
                        <div class="cb-stat-sub">Tools spend: {{ Number(dashboardData.metrics?.totalToolsInvestment || 0).toFixed(2) }}</div>
                    </div>
                    <div class="cb-stat-card">
                        <div class="cb-stat-label">Hours Logged</div>
                        <div class="cb-stat-value">{{ Number(dashboardData.metrics?.totalHoursSpent || 0).toFixed(1) }} h</div>
                        <div class="cb-stat-sub">Across parts &amp; tasks</div>
                    </div>
                </div>

                <div class="cb-two-col">
                    <section class="cb-panel">
                        <h2 class="cb-panel-title"><cb-icon name="icon-folder" />My Projects Overview</h2>
                        <div class="cb-table-wrap">
                            <table class="cb-table">
                                <thead><tr><th>Project</th><th>Status</th><th>Progress</th><th>Open</th></tr></thead>
                                <tbody>
                                    <tr v-for="p in (dashboardData.projects || [])" :key="p.id">
                                        <td><strong>{{ p.name }}</strong></td>
                                        <td><span :class="statusBadgeClass(p.status)">{{ p.status }}</span></td>
                                        <td>{{ p.progress }}%</td>
                                        <td><a class="cb-btn cb-btn-primary cb-btn-sm" :href="'/projects/' + p.id + '/parts'" @click.prevent="navigate('/projects/' + p.id + '/parts')">Parts ({{ p.partsCount }})</a></td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </section>

                    <section class="cb-panel">
                        <h2 class="cb-panel-title"><cb-icon name="icon-user" />Profile Settings &amp; Avatar</h2>
                        <form @submit.prevent="savePreferences">
                            <div class="cb-form-grid">
                                <div class="cb-form-group">
                                    <label class="cb-label">Language</label>
                                    <select class="cb-select" v-model="prefForm.language">
                                        <option v-for="l in store.lookups.languages" :key="l.code || l" :value="l.code || l">{{ l.name || l }}</option>
                                    </select>
                                </div>
                                <div class="cb-form-group">
                                    <label class="cb-label">Currency</label>
                                    <select class="cb-select" v-model="prefForm.currency">
                                        <option v-for="c in store.lookups.currencies" :key="c.code || c" :value="c.code || c">{{ c.code || c }}</option>
                                    </select>
                                </div>
                                <div class="cb-form-group">
                                    <label class="cb-label">New Password (optional)</label>
                                    <input class="cb-input" type="password" v-model="prefForm.newPassword" placeholder="Leave blank to keep current" />
                                </div>
                                <div class="cb-form-group">
                                    <label class="cb-label">Upload Avatar Image</label>
                                    <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(prefForm, 'avatarFile', 'avatarPreview', $event)" />
                                    <img v-if="prefForm.avatarPreview" class="cb-img-preview" :src="prefForm.avatarPreview" alt="Avatar preview" />
                                </div>
                            </div>
                            <button type="submit" class="cb-btn cb-btn-primary" :disabled="prefForm.saving">
                                <span v-if="prefForm.saving" class="cb-spinner cb-spinner-sm"></span>
                                <span>Save Preferences</span>
                            </button>
                        </form>
                    </section>
                </div>

                <!-- Admin Management Panel -->
                <section v-if="isAdmin" class="cb-panel">
                    <div class="cb-section-header" style="margin-top:0;">
                        <h2 class="cb-panel-title"><cb-icon name="icon-shield" />Admin Panel: Categories &amp; Users</h2>
                        <button type="button" class="cb-btn cb-btn-primary cb-btn-sm" @click="openLookupModal">
                            <cb-icon name="icon-plus" cls="cb-icon cb-icon-sm" /><span>Add Lookup Category Item</span>
                        </button>
                    </div>
                    <div class="cb-table-wrap">
                        <table class="cb-table">
                            <thead><tr><th>ID</th><th>User</th><th>Email</th><th>Role</th><th>Action</th></tr></thead>
                            <tbody>
                                <tr v-for="u in adminUsers" :key="u.id">
                                    <td>#{{ u.id }}</td>
                                    <td>
                                        <span class="cb-owner-chip">
                                            <img class="cb-avatar-sm" :src="resolveAvatar(u.avatarUrl)" :alt="u.username" @error="onImgError" />
                                            <strong>{{ u.username }}</strong>
                                        </span>
                                    </td>
                                    <td>{{ u.email }}</td>
                                    <td><span class="cb-badge" :class="u.type >= 1 ? 'cb-role-admin' : 'cb-role-member'">{{ u.role }}</span></td>
                                    <td>
                                        <button v-if="u.type === 0" type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="promoteUser(u)">Promote to Admin</button>
                                        <span v-else class="cb-muted">Protected Admin</span>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </section>
            </template>
        </section>

        <!-- VIEW: LOGIN -->
        <section v-else-if="route.name === 'login'" class="cb-fade-up">
            <div class="cb-panel cb-auth-card">
                <h1 class="cb-panel-title"><cb-icon name="icon-login" />Sign In to Cosplabuilder</h1>
                <p class="cb-card-desc">Authenticate to receive a short-lived Bearer Access Token and rotating Refresh Token.</p>

                <div v-if="loginForm.error" class="cb-alert cb-alert-error">
                    <cb-icon name="icon-alert" /><span>{{ loginForm.error }}</span>
                </div>

                <form @submit.prevent="submitLogin">
                    <div class="cb-form-group">
                        <label class="cb-label">Username or Email</label>
                        <input class="cb-input" type="text" v-model="loginForm.usernameOrEmail" placeholder="Username or email" required />
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Password</label>
                        <input class="cb-input" type="password" v-model="loginForm.password" placeholder="Enter password" required />
                    </div>
                    <div class="cb-hero-actions cb-mt-1">
                        <button type="submit" class="cb-btn cb-btn-primary" :disabled="loginForm.submitting">
                            <span v-if="loginForm.submitting" class="cb-spinner cb-spinner-sm"></span>
                            <cb-icon v-else name="icon-login" cls="cb-icon cb-icon-sm" />
                            <span>Sign In</span>
                        </button>
                        <a class="cb-btn cb-btn-outline" href="/register" @click.prevent="navigate('/register')">Create Account</a>
                    </div>
                </form>

                <hr style="border-color: var(--cb-border); margin: 1.35rem 0;" />

                <h2 class="cb-panel-title" style="font-size:1rem;"><cb-icon name="icon-shield" cls="cb-icon cb-icon-sm" />External Identity Provider (Google / Discord)</h2>
                <form @submit.prevent="submitExternalLogin">
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Provider</label>
                            <select class="cb-select" v-model="loginForm.externalProvider">
                                <option value="google">Google (ID Token)</option>
                                <option value="discord">Discord (Access Token)</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">External Token</label>
                            <input class="cb-input" type="text" v-model="loginForm.externalToken" placeholder="Paste provider token..." />
                        </div>
                    </div>
                    <button type="submit" class="cb-btn cb-btn-secondary cb-btn-sm" :disabled="loginForm.submitting">Sign In with External Provider</button>
                </form>
            </div>
        </section>

        <!-- VIEW: REGISTER -->
        <section v-else-if="route.name === 'register'" class="cb-fade-up">
            <div class="cb-panel cb-auth-card">
                <h1 class="cb-panel-title"><cb-icon name="icon-register" />Create Cosplabuilder Account</h1>
                <p class="cb-card-desc">Register via JSON API (<code>POST /api/auth/register</code>) and immediately receive JWT + Refresh Tokens.</p>

                <div v-if="registerForm.error" class="cb-alert cb-alert-error">
                    <cb-icon name="icon-alert" /><span>{{ registerForm.error }}</span>
                </div>

                <form @submit.prevent="submitRegister">
                    <div class="cb-form-group">
                        <label class="cb-label">Username</label>
                        <input class="cb-input" type="text" v-model="registerForm.username" maxlength="32" required />
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Email Address</label>
                        <input class="cb-input" type="email" v-model="registerForm.email" maxlength="255" required />
                    </div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Password (min 6 chars)</label>
                            <input class="cb-input" type="password" v-model="registerForm.password" required />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Confirm Password</label>
                            <input class="cb-input" type="password" v-model="registerForm.confirmPassword" required />
                        </div>
                    </div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Language</label>
                            <select class="cb-select" v-model="registerForm.language">
                                <option v-for="l in store.lookups.languages" :key="l.code || l" :value="l.code || l">{{ l.name || l }}</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Currency</label>
                            <select class="cb-select" v-model="registerForm.currency">
                                <option v-for="c in store.lookups.currencies" :key="c.code || c" :value="c.code || c">{{ c.code || c }}</option>
                            </select>
                        </div>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Profile Avatar (optional)</label>
                        <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(registerForm, 'avatarFile', 'avatarPreview', $event)" />
                        <img v-if="registerForm.avatarPreview" class="cb-img-preview" :src="registerForm.avatarPreview" alt="Avatar preview" />
                    </div>
                    <div class="cb-hero-actions cb-mt-1">
                        <button type="submit" class="cb-btn cb-btn-primary" :disabled="registerForm.submitting">
                            <span v-if="registerForm.submitting" class="cb-spinner cb-spinner-sm"></span>
                            <cb-icon v-else name="icon-register" cls="cb-icon cb-icon-sm" />
                            <span>Register &amp; Sign In</span>
                        </button>
                        <a class="cb-btn cb-btn-outline" href="/login" @click.prevent="navigate('/login')">Already have an account?</a>
                    </div>
                </form>
            </div>
        </section>

        <!-- VIEW: INTERACTIVE API & OAUTH 2.0 CONSOLE -->
        <section v-else-if="route.name === 'apiConsole'" class="cb-fade-up">
            <div class="cb-breadcrumb">
                <a href="/" @click.prevent="navigate('/')">Home</a>
                <span class="cb-breadcrumb-sep">&rsaquo;</span>
                <span class="cb-breadcrumb-current">REST API &amp; OAuth 2.0 Console</span>
            </div>

            <div v-if="!isAuth" class="cb-panel">
                <h1 class="cb-panel-title"><cb-icon name="icon-shield" />Authentication Required</h1>
                <p class="cb-muted">Please sign in with an Administrator account to access the REST API &amp; OAuth 2.0 Console.</p>
                <a class="cb-btn cb-btn-primary" href="/login?returnUrl=%2Fapi-console" @click.prevent="navigate('/login?returnUrl=%2Fapi-console')">Sign In</a>
            </div>

            <div v-else-if="!isAdmin" class="cb-panel">
                <span class="cb-badge cb-status-abandoned">HTTP 403 Forbidden</span>
                <h1 class="cb-panel-title cb-mt-1"><cb-icon name="icon-shield" />Administrator Privileges Required</h1>
                <p class="cb-muted">Only logged-in Administrators can view and execute requests in the API Console.</p>
                <a class="cb-btn cb-btn-primary" href="/" @click.prevent="navigate('/')">Return Home</a>
            </div>

            <div v-else class="cb-api-console">
                <h1 class="cb-panel-title"><cb-icon name="icon-terminal" />Interactive REST API &amp; OAuth 2.0 Console</h1>
                <p class="cb-card-desc">Execute live JSON requests against all Cosplabuilder REST and OAuth 2.0 endpoints using your active Bearer token.</p>

                <div class="cb-status-grid">
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/.well-known/oauth-authorization-server')">GET OAuth Discovery</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/auth/me')">GET /api/auth/me</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/projects?page=1&pageSize=4')">GET /api/projects</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('GET', '/api/projects?page=1&pageSize=4', '', true)">Conditional GET (304)</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/parts')">GET /api/parts</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/tasks')">GET /api/tasks</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/tools')">GET /api/tools</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/materials')">GET /api/materials</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/dashboard')">GET /api/dashboard</button>
                    <button type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/lookups')">GET /api/lookups</button>
                    <button v-if="isAdmin" type="button" class="cb-btn cb-btn-secondary cb-btn-sm" @click="runConsolePreset('GET', '/api/admin/users')">GET /api/admin/users</button>
                </div>

                <div class="cb-status-grid">
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('POST', '/oauth/token', 'grant_type=')">OAuth 400 invalid_request</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('POST', '/oauth/token', 'grant_type=password&client_id=cosplabuilder-postman&client_secret=wrong')">OAuth 401 invalid_client</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('POST', '/oauth/token', 'grant_type=client_credentials&client_id=cosplabuilder-mobile')">OAuth 400 unauthorized_client</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('POST', '/oauth/token', 'grant_type=unknown_grant&client_id=cosplabuilder-mobile')">OAuth 400 unsupported_grant_type</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('POST', '/oauth/token', 'grant_type=password&client_id=cosplabuilder-mobile&username=x&password=y&scope=bad_scope')">OAuth 400 invalid_scope</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('GET', '/api/status/403')">Status 403</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('GET', '/api/status/404')">Status 404</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('DELETE', '/api/lookups')">Status 405</button>
                    <button type="button" class="cb-btn cb-btn-outline cb-btn-sm" @click="runConsolePreset('GET', '/api/status/422')">Status 422</button>
                </div>

                <div class="cb-form-grid">
                    <div class="cb-form-group">
                        <label class="cb-label">HTTP Method</label>
                        <select class="cb-select" v-model="consoleState.method">
                            <option value="GET">GET</option>
                            <option value="POST">POST</option>
                            <option value="PUT">PUT</option>
                            <option value="DELETE">DELETE</option>
                        </select>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Endpoint URL</label>
                        <input class="cb-input" type="text" v-model="consoleState.url" />
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Request Body (JSON or form-urlencoded)</label>
                        <input class="cb-input" type="text" v-model="consoleState.body" placeholder='{"name":"Item"}' />
                    </div>
                </div>
                <button type="button" class="cb-btn cb-btn-primary" :disabled="consoleState.running" @click="executeConsoleRequest(false)">
                    <span v-if="consoleState.running" class="cb-spinner cb-spinner-sm"></span>
                    <span>Execute Request</span>
                </button>
                <pre class="cb-code-output">{{ consoleState.output }}</pre>
            </div>
        </section>
    </main>

    <!-- Footer -->
    <footer class="cb-footer">
        <div class="cb-footer-inner">
            <div class="cb-owner-chip">
                <cb-icon name="icon-sword" />
                <span>&copy; 2026 Cosplabuilder &mdash; Vue 3 JSON SPA &amp; OAuth 2.0 Workshop Planner</span>
            </div>
            <div class="cb-footer-links">
                <a class="cb-footer-link" href="/" @click.prevent="navigate('/')"><cb-icon name="icon-home" cls="cb-icon cb-icon-sm" />Home</a>
                <a class="cb-footer-link" href="/projects" @click.prevent="navigate('/projects')"><cb-icon name="icon-folder" cls="cb-icon cb-icon-sm" />Projects</a>
                <a v-if="isAuth" class="cb-footer-link" href="/tools" @click.prevent="navigate('/tools')"><cb-icon name="icon-wrench" cls="cb-icon cb-icon-sm" />Tools</a>
                <a v-if="isAuth" class="cb-footer-link" href="/materials" @click.prevent="navigate('/materials')"><cb-icon name="icon-layers" cls="cb-icon cb-icon-sm" />Materials</a>
                <a v-if="isAuth" class="cb-footer-link" href="/dashboard" @click.prevent="navigate('/dashboard')"><cb-icon name="icon-dashboard" cls="cb-icon cb-icon-sm" />Dashboard</a>
                <a v-if="isAdmin" class="cb-footer-link" href="/api-console" @click.prevent="navigate('/api-console')"><cb-icon name="icon-terminal" cls="cb-icon cb-icon-sm" />API Console</a>
            </div>
        </div>
    </footer>

    <!-- MODAL: CREATE / EDIT PROJECT -->
    <div v-if="projectModal.open" class="cb-modal-backdrop" @click.self="projectModal.open = false">
        <div class="cb-modal" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title">
                    <cb-icon :name="projectModal.mode === 'create' ? 'icon-plus' : 'icon-edit'" />
                    <span>{{ projectModal.mode === 'create' ? 'Create Cosplay Project' : 'Edit Cosplay Project' }}</span>
                </h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="projectModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="saveProjectModal">
                <div class="cb-modal-body">
                    <div v-if="projectModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ projectModal.error }}</span></div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Project Name *</label>
                            <input class="cb-input" type="text" v-model="projectModal.form.name" maxlength="127" required />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Fandom / Universe</label>
                            <input class="cb-input" type="text" v-model="projectModal.form.fandom" maxlength="127" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Character</label>
                            <input class="cb-input" type="text" v-model="projectModal.form.character" maxlength="127" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Status (Dropdown)</label>
                            <select class="cb-select" v-model="projectModal.form.status">
                                <option v-for="s in store.lookups.projectStatuses" :key="s" :value="s">{{ s }}</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Creation Date (Date Picker)</label>
                            <input class="cb-input" type="date" v-model="projectModal.form.creationDate" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Completion Date (Date Picker)</label>
                            <input class="cb-input" type="date" v-model="projectModal.form.completionDate" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Budget (Number Spinner)</label>
                            <input class="cb-input" type="number" step="0.01" min="0" v-model="projectModal.form.budget" placeholder="250.00" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Visibility (Radio Choice)</label>
                            <div class="cb-radio-group">
                                <label class="cb-radio-pill" :class="{ active: !projectModal.form.isPublic }">
                                    <input type="radio" :value="false" v-model="projectModal.form.isPublic" /><span>Private</span>
                                </label>
                                <label class="cb-radio-pill" :class="{ active: projectModal.form.isPublic }">
                                    <input type="radio" :value="true" v-model="projectModal.form.isPublic" /><span>Public</span>
                                </label>
                            </div>
                        </div>
                    </div>

                    <div class="cb-form-group">
                        <label class="cb-label">Progress ({{ projectModal.form.progress }}% — Range Slider &amp; Spinner)</label>
                        <div class="cb-range-row">
                            <input class="cb-range" type="range" min="0" max="100" step="1" v-model.number="projectModal.form.progress" />
                            <input class="cb-input cb-range-val" type="number" min="0" max="100" step="1" v-model.number="projectModal.form.progress" />
                        </div>
                    </div>

                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Cover Image Upload</label>
                            <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(projectModal, 'imageFile', 'imagePreview', $event)" />
                            <img v-if="projectModal.imagePreview" class="cb-img-preview" :src="projectModal.imagePreview" alt="Project preview" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Image Alt Text</label>
                            <input class="cb-input" type="text" v-model="projectModal.imageAlt" maxlength="500" placeholder="Cover image description" />
                        </div>
                    </div>

                    <div class="cb-form-group">
                        <label class="cb-label">Description (Textarea)</label>
                        <textarea class="cb-textarea" v-model="projectModal.form.description" placeholder="Build notes, convention deadlines..."></textarea>
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="projectModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="projectModal.saving">
                        <span v-if="projectModal.saving" class="cb-spinner cb-spinner-sm"></span>
                        <span>{{ projectModal.mode === 'create' ? 'Create Project' : 'Save Changes' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: CREATE / EDIT PART -->
    <div v-if="partModal.open" class="cb-modal-backdrop" @click.self="partModal.open = false">
        <div class="cb-modal" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-puzzle" /><span>{{ partModal.mode === 'create' ? 'Add Costume Part' : 'Edit Costume Part' }}</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="partModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="savePartModal">
                <div class="cb-modal-body">
                    <div v-if="partModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ partModal.error }}</span></div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Part Name *</label>
                            <input class="cb-input" type="text" v-model="partModal.form.name" maxlength="127" required />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Part Type</label>
                            <select class="cb-select" v-model="partModal.form.type">
                                <option v-for="pt in store.lookups.partTypes" :key="pt" :value="pt">{{ pt }}</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Price</label>
                            <input class="cb-input" type="number" step="0.01" min="0" v-model.number="partModal.form.price" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Crafting Hours</label>
                            <input class="cb-input" type="number" step="0.5" min="0" v-model.number="partModal.form.time" />
                        </div>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Progress ({{ partModal.form.progress }}%)</label>
                        <div class="cb-range-row">
                            <input class="cb-range" type="range" min="0" max="100" step="1" v-model.number="partModal.form.progress" />
                            <input class="cb-input cb-range-val" type="number" min="0" max="100" step="1" v-model.number="partModal.form.progress" />
                        </div>
                    </div>
                    <div class="cb-form-group" v-if="ownedMaterials.length > 0">
                        <label class="cb-label">Link Owned Materials (Checkboxes)</label>
                        <div class="cb-checkbox-grid">
                            <label v-for="m in ownedMaterials" :key="m.id" class="cb-checkbox-item">
                                <input type="checkbox" :value="m.id" v-model="partModal.form.linkedMaterialIds" />
                                <span>{{ m.name }} ({{ m.materialType }})</span>
                            </label>
                        </div>
                    </div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Part Image Upload</label>
                            <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(partModal, 'imageFile', 'imagePreview', $event)" />
                            <img v-if="partModal.imagePreview" class="cb-img-preview" :src="partModal.imagePreview" alt="Part preview" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Image Alt Text</label>
                            <input class="cb-input" type="text" v-model="partModal.imageAlt" maxlength="500" />
                        </div>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Fabrication Notes</label>
                        <textarea class="cb-textarea" v-model="partModal.form.description"></textarea>
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="partModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="partModal.saving">
                        <span v-if="partModal.saving" class="cb-spinner cb-spinner-sm"></span>
                        <span>{{ partModal.mode === 'create' ? 'Create Part' : 'Save Part' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: CREATE / EDIT TASK -->
    <div v-if="taskModal.open" class="cb-modal-backdrop" @click.self="taskModal.open = false">
        <div class="cb-modal cb-modal-sm" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-check-square" /><span>{{ taskModal.mode === 'create' ? 'Create Build Task' : 'Edit Build Task' }}</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="taskModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="saveTaskModal">
                <div class="cb-modal-body">
                    <div v-if="taskModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ taskModal.error }}</span></div>
                    <div class="cb-form-group">
                        <label class="cb-label">Task Name *</label>
                        <input class="cb-input" type="text" v-model="taskModal.form.name" maxlength="127" required />
                    </div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Task Type</label>
                            <select class="cb-select" v-model="taskModal.form.type">
                                <option v-for="tt in store.lookups.taskTypes" :key="tt" :value="tt">{{ tt }}</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Hours</label>
                            <input class="cb-input" type="number" step="0.5" min="0" v-model.number="taskModal.form.time" />
                        </div>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-checkbox-item">
                            <input type="checkbox" v-model="taskModal.form.isCompleted" />
                            <span>Mark task as completed</span>
                        </label>
                    </div>
                    <div class="cb-form-group" v-if="taskModal.form.isCompleted">
                        <label class="cb-label">Completion Date</label>
                        <input class="cb-input" type="date" v-model="taskModal.form.completionDate" />
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Notes</label>
                        <textarea class="cb-textarea" v-model="taskModal.form.description"></textarea>
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="taskModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="taskModal.saving">
                        <span v-if="taskModal.saving" class="cb-spinner cb-spinner-sm"></span>
                        <span>{{ taskModal.mode === 'create' ? 'Create Task' : 'Save Task' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: CREATE / EDIT TOOL -->
    <div v-if="toolModal.open" class="cb-modal-backdrop" @click.self="toolModal.open = false">
        <div class="cb-modal" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-wrench" /><span>{{ toolModal.mode === 'create' ? 'Add Workshop Tool' : 'Edit Workshop Tool' }}</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="toolModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="saveToolModal">
                <div class="cb-modal-body">
                    <div v-if="toolModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ toolModal.error }}</span></div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Tool Name *</label>
                            <input class="cb-input" type="text" v-model="toolModal.form.name" maxlength="127" required />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Tool Type</label>
                            <select class="cb-select" v-model="toolModal.form.toolType">
                                <option v-for="tt in store.lookups.toolTypes" :key="tt" :value="tt">{{ tt }}</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Price</label>
                            <input class="cb-input" type="number" step="0.01" min="0" v-model.number="toolModal.form.price" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Upload Tool Image</label>
                            <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(toolModal, 'imageFile', 'imagePreview', $event)" />
                            <img v-if="toolModal.imagePreview" class="cb-img-preview" :src="toolModal.imagePreview" alt="Tool preview" />
                        </div>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Description</label>
                        <textarea class="cb-textarea" v-model="toolModal.form.description"></textarea>
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="toolModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="toolModal.saving">
                        <span v-if="toolModal.saving" class="cb-spinner cb-spinner-sm"></span>
                        <span>{{ toolModal.mode === 'create' ? 'Save Tool' : 'Update Tool' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: CREATE / EDIT MATERIAL -->
    <div v-if="materialModal.open" class="cb-modal-backdrop" @click.self="materialModal.open = false">
        <div class="cb-modal" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-layers" /><span>{{ materialModal.mode === 'create' ? 'Add Cosplay Material' : 'Edit Cosplay Material' }}</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="materialModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="saveMaterialModal">
                <div class="cb-modal-body">
                    <div v-if="materialModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ materialModal.error }}</span></div>
                    <div class="cb-form-grid">
                        <div class="cb-form-group">
                            <label class="cb-label">Material Name *</label>
                            <input class="cb-input" type="text" v-model="materialModal.form.name" maxlength="127" required />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Material Type</label>
                            <select class="cb-select" v-model="materialModal.form.materialType">
                                <option v-for="mt in store.lookups.materialTypes" :key="mt" :value="mt">{{ mt }}</option>
                            </select>
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Price</label>
                            <input class="cb-input" type="number" step="0.01" min="0" v-model.number="materialModal.form.price" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Amount / Quantity</label>
                            <input class="cb-input" type="number" step="0.1" min="0" v-model.number="materialModal.form.amount" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Supplier / Source</label>
                            <input class="cb-input" type="text" v-model="materialModal.form.source" maxlength="255" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Purchase Date</label>
                            <input class="cb-input" type="date" v-model="materialModal.form.buyDate" />
                        </div>
                        <div class="cb-form-group">
                            <label class="cb-label">Upload Material Swatch</label>
                            <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(materialModal, 'imageFile', 'imagePreview', $event)" />
                            <img v-if="materialModal.imagePreview" class="cb-img-preview" :src="materialModal.imagePreview" alt="Material preview" />
                        </div>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Description</label>
                        <textarea class="cb-textarea" v-model="materialModal.form.description"></textarea>
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="materialModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="materialModal.saving">
                        <span v-if="materialModal.saving" class="cb-spinner cb-spinner-sm"></span>
                        <span>{{ materialModal.mode === 'create' ? 'Save Material' : 'Update Material' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: ADD REFERENCE -->
    <div v-if="refModal.open" class="cb-modal-backdrop" @click.self="refModal.open = false">
        <div class="cb-modal cb-modal-sm" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-link" /><span>Add Reference</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="refModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="saveRefModal">
                <div class="cb-modal-body">
                    <div v-if="refModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ refModal.error }}</span></div>
                    <div class="cb-form-group">
                        <label class="cb-label">Reference Title *</label>
                        <input class="cb-input" type="text" v-model="refModal.form.name" maxlength="127" required />
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Type</label>
                        <select class="cb-select" v-model="refModal.form.type">
                            <option v-for="rt in store.lookups.referenceTypes" :key="rt" :value="rt">{{ rt }}</option>
                        </select>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">External URL</label>
                        <input class="cb-input" type="url" v-model="refModal.form.link" placeholder="https://..." />
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">Upload Reference Image</label>
                        <input class="cb-input" type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.svg" @change="handleFileSelect(refModal, 'imageFile', 'imagePreview', $event)" />
                        <img v-if="refModal.imagePreview" class="cb-img-preview" :src="refModal.imagePreview" alt="Ref preview" />
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="refModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="refModal.saving">
                        <span v-if="refModal.saving" class="cb-spinner cb-spinner-sm"></span>
                        <span>Save Reference</span>
                    </button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: ADMIN ADD LOOKUP CATEGORY ITEM -->
    <div v-if="lookupModal.open" class="cb-modal-backdrop" @click.self="lookupModal.open = false">
        <div class="cb-modal cb-modal-sm" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-shield" /><span>Add Lookup Category Item</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="lookupModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <form @submit.prevent="saveLookupModal">
                <div class="cb-modal-body">
                    <div v-if="lookupModal.error" class="cb-alert cb-alert-error"><cb-icon name="icon-alert" /><span>{{ lookupModal.error }}</span></div>
                    <div class="cb-form-group">
                        <label class="cb-label">Category</label>
                        <select class="cb-select" v-model="lookupModal.category">
                            <option value="tasktype">Task Type</option>
                            <option value="parttype">Part Type</option>
                            <option value="projectstatus">Project Status</option>
                            <option value="tooltype">Tool Type</option>
                            <option value="materialtype">Material Type</option>
                            <option value="referencetype">Reference Type</option>
                        </select>
                    </div>
                    <div class="cb-form-group">
                        <label class="cb-label">New Value Name *</label>
                        <input class="cb-input" type="text" v-model="lookupModal.name" maxlength="32" required />
                    </div>
                </div>
                <div class="cb-modal-footer">
                    <button type="button" class="cb-btn cb-btn-secondary" @click="lookupModal.open = false">Cancel</button>
                    <button type="submit" class="cb-btn cb-btn-primary" :disabled="lookupModal.saving">Add Value</button>
                </div>
            </form>
        </div>
    </div>

    <!-- MODAL: DELETE CONFIRMATION -->
    <div v-if="deleteModal.open" class="cb-modal-backdrop" @click.self="deleteModal.open = false">
        <div class="cb-modal cb-modal-sm cb-modal-danger" role="dialog" aria-modal="true">
            <div class="cb-modal-header">
                <h2 class="cb-modal-title"><cb-icon name="icon-trash" /><span>{{ deleteModal.title }}</span></h2>
                <button type="button" class="cb-modal-close" aria-label="Close" @click="deleteModal.open = false"><cb-icon name="icon-close" /></button>
            </div>
            <div class="cb-modal-body">
                <p>{{ deleteModal.message }}</p>
            </div>
            <div class="cb-modal-footer">
                <button type="button" class="cb-btn cb-btn-secondary" @click="deleteModal.open = false">Cancel</button>
                <button type="button" class="cb-btn cb-btn-danger" :disabled="deleteModal.deleting" @click="executeDeleteConfirmed">
                    <span v-if="deleteModal.deleting" class="cb-spinner cb-spinner-sm"></span>
                    <span>Confirm Delete</span>
                </button>
            </div>
        </div>
    </div>

    <!-- ANIMATED TOAST NOTIFICATIONS -->
    <div class="cb-toast-stack" aria-live="polite">
        <div v-for="t in store.toasts" :key="t.id" class="cb-toast" :class="'cb-toast-' + t.type">
            <cb-icon :name="t.type === 'success' ? 'icon-check' : (t.type === 'error' || t.type === 'warning' ? 'icon-alert' : 'icon-info')" />
            <div class="cb-toast-body">
                <div class="cb-toast-title">{{ t.title }}</div>
                <div class="cb-toast-msg">{{ t.message }}</div>
            </div>
            <button type="button" class="cb-toast-close" aria-label="Dismiss" @click="dismissToast(t.id)">
                <cb-icon name="icon-close" cls="cb-icon cb-icon-sm" />
            </button>
        </div>
    </div>
</div>
`
    });

    app.mount("#cb-app");
})();
