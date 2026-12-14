# Cosplabuilder

Cosplay project, costume part, task, and workshop inventory manager built with **ASP.NET Core (.NET 10)**, **Entity Framework Core**, **MySQL**, **Vue 3**, and **OAuth 2.0 + JWT authentication**.

## Tech Stack

- **Backend:** ASP.NET Core MVC & REST API (`.NET 10`)
- **Database:** MySQL 8.0+ (`utf8mb4_lithuanian_ci`) via `Pomelo.EntityFrameworkCore.MySql` (EF Core 9)
- **Frontend:** Razor Views + Vue 3 SPA (`wwwroot/js/app.js`, `wwwroot/js/api.js`) + Bootstrap
- **Authentication & Authorization:** OAuth 2.0 (`authorization_code` + PKCE, `password`, `refresh_token`, `client_credentials`, `external_token` for Google/Discord) + HS256 JWT Bearer & HttpOnly cookies

## Features

- **Cosplay Projects:** Create, filter, paginate, update, and delete public or private projects with budget, progress, status, and cover image tracking.
- **Parts & Tasks:** Break projects down into costume parts (`Part`), link materials (`MaterialUse`), and track build/buy/research tasks (`Task`).
- **References & Media:** Attach external reference links and upload images (`POST /api/images`) stored in both `wwwroot/uploads/` and `Media/`.
- **Workshop Inventory:** Manage personal `Tools` and `Materials` with lookup classifications.
- **Dashboard & Metrics:** Composite user overview (`GET /api/dashboard`) and Admin user inspection (`GET /api/dashboard/{userId}`).
- **Lookups & Admin Console:** Dynamic taxonomy tables (`ProjectStatus`, `PartType`, `TaskType`, `ToolType`, `MaterialType`, `ReferenceType`, `Language`, `Currency`) extendable by Administrators, plus built-in Admin & API Console views (`/Admin`, `/api-console`).

## Authentication, Authorization & Token Lifecycle

- **Access Token (Stateless JWT, 10 min):** Signed with **HMAC-SHA256 (`HS256`)** using `JwtSettings:SecretKey`. Contains `sub`, `name`, `email`, `role`, `user_type`, `jti`, `client_id`, `scope`, `auth_provider`, `iss`, `aud`, and `exp`. Not stored or blacklisted server-side—expires naturally.
- **Refresh Token (Revocable Opaque Token, 7 days):** 64 cryptographically random bytes encoded as Base64URL. Stored in MySQL (`RefreshToken`) strictly as a **SHA-256 hash** alongside `FamilyId` and `RevokedAtUtc`.
  - **Rotation & Reuse Detection:** Every refresh marks the previous refresh token `"Rotated"` and issues a new pair in the same `FamilyId`. Replaying an already-rotated token immediately revokes the entire token family (`400 invalid_grant`).
  - **Revocation & Logout:** Only refresh tokens are revocable (`POST /api/auth/logout`, `POST /logout`, `POST /oauth/revoke`). Attempting to revoke an access token at `/oauth/revoke` returns `400 unsupported_token_type` per RFC 7009 §2.2.1.
- **Dual Token Transport:**
  - `Authorization: Bearer <jwt>` header (priority 1, for REST and mobile clients).
  - `HttpOnly`, `Secure`, `SameSite=Lax` cookies (`Cosplabuilder.AccessToken`, `Cosplabuilder.RefreshToken`) for browser MVC sessions, paired with silent refresh middleware in `Program.cs`.
- **Authorization (RBAC + Ownership):**
  - **3 Roles:** `Guest` (unauthenticated), `Member` (`User.Type == 0`), `Admin` (`User.Type >= 1`). Roles are carried in the signed JWT claim (fully stateless—no database query per request) and refresh when the 10-minute access token is rotated.
  - **Ownership Checks (`UserAccess.CanManageResource`):** Members can only view/modify/delete their own private projects, parts, tasks, references, tools, and materials (`403 Forbidden` on another user's resources); Admins can manage all resources and extend lookup categories.
  - **Key Status Codes:** `401 Unauthorized` (missing, expired, or tampered JWT / bad credentials), `403 Forbidden` (insufficient role or non-owner), `400 invalid_grant` (revoked/expired/reused refresh token).

## Project Structure

```text
Cosplabuilder/
├── Controllers/        # MVC & REST API controllers (Data, OAuth, Login, Register, Profile, Home)
├── Helpers/            # UserAccess (RBAC/ownership/ETag), PasswordHasher, ImageNameHasher
├── Models/             # EF Core entities, OAuth models, and input DTOs
├── Properties/         # launchSettings.json & material_owners.json
├── Services/           # OAuthTokenService, EmailService (seed data & media sync)
├── Views/              # Razor views & AppDBContext (Views/Data/AppDBContext.cs)
├── wwwroot/            # Static assets, Vue 3 app (js/app.js, js/api.js), CSS, uploads
├── Program.cs          # DI, JWT/Cookie auth, silent refresh, exception shield middleware
├── appsettings.json    # DB connection, JwtSettings, OAuthSettings, ExternalAuth
└── api-spec.yaml       # OpenAPI 3.0.3 API specification with request/response examples
```

## Prerequisites & Running Locally

1. **Prerequisites:**
   - [.NET 10 SDK](https://dotnet.microsoft.com/download)
   - MySQL Server 8.0+ (running locally on port `3306` with database `cosplabuilder`, or update `ConnectionStrings:DefaultConnection` in `appsettings.json`).
2. **Configuration (`appsettings.json`):**
   - `ConnectionStrings:DefaultConnection`: MySQL connection string.
   - `JwtSettings`: `SecretKey`, `Issuer`, `Audience`, `AccessTokenExpirationMinutes` (default `10`), `RefreshTokenExpirationDays` (default `7`), `AuthorizationCodeExpirationMinutes` (default `5`).
   - `OAuthSettings`: `WebClientSecret`, `PostmanClientSecret`.
   - `ExternalAuth`: Optional `Google` and `Discord` client IDs/endpoints.
3. **Run the Application:**
   ```bash
   dotnet run
   ```
   - HTTP: `http://localhost:5111`
   - HTTPS profile: `dotnet run --launch-profile https` (`https://localhost:7003` and `http://localhost:5111`)
   - On startup, `EmailService.EnsureSeedDataAsync` and `OAuthTokenService.EnsureOAuthSchemaAndSeedAsync` automatically create OAuth tables (`OAuthClient`, `OAuthAuthorizationCode`, `RefreshToken`, `ExternalUserLogin`) and seed lookup tables and default OAuth clients (`cosplabuilder-web`, `cosplabuilder-mobile`, `cosplabuilder-postman`).

## API Endpoints Reference

> **OpenAPI 3.0.3 Specification:** Full machine- and human-readable API documentation with all possible HTTP response codes, schemas, and concrete request/response usage examples is available in [`api-spec.yaml`](./api-spec.yaml). You can preview it directly on GitHub or paste/import it into [Swagger Editor](https://editor.swagger.io).

### Authentication & OAuth 2.0 (`OAuthController`, `LoginController`)
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/.well-known/oauth-authorization-server` | OAuth 2.0 server metadata discovery |
| `GET`/`POST` | `/oauth/authorize` | Authorization Code (+ PKCE) consent/code endpoint |
| `POST` | `/oauth/token` | Issue/refresh tokens (`password`, `authorization_code`, `refresh_token`, `client_credentials`, `external_token`) |
| `POST` | `/oauth/revoke` | Revoke refresh tokens (`400 unsupported_token_type` for access tokens) |
| `POST` | `/oauth/introspect` | Check active status & claims of a JWT or refresh token |
| `POST` | `/api/auth/register` | Register a new `Member` account and issue token pair |
| `POST` | `/api/auth/login` | JSON login returning JWT + refresh token + sets cookies |
| `POST` | `/api/auth/refresh` | Rotate refresh token and obtain new token pair |
| `POST` | `/api/auth/logout` | Revoke refresh token (or all with `revoke_all: true`) and clear cookies |
| `POST` | `/api/auth/external/{provider?}` | Exchange Google ID token or Discord access token |
| `GET` | `/api/auth/me` | Current authenticated user profile and JWT claim summary |
| `PUT` | `/api/auth/preferences` | Update language, currency, password, or avatar |

### Projects, Parts, Tasks & References (`DataController`)
| Method | Endpoint | Description |
|---|---|---|
| `GET`/`POST` | `/api/projects` | List (paginated/filtered) or create a project |
| `GET`/`PUT`/`DELETE` | `/api/projects/{projectId}` | Read, update, or delete a project |
| `GET`/`POST` | `/api/parts`, `/api/projects/{projectId}/parts` | List or create costume parts |
| `GET`/`PUT`/`DELETE` | `/api/parts/{partId}`, `/api/projects/{projectId}/parts/{partId}` | Read, update, or delete a part |
| `GET`/`POST` | `/api/tasks`, `/api/projects/{projectId}/parts/{partId}/tasks` | List or create tasks |
| `GET`/`PUT`/`DELETE` | `/api/tasks/{taskId}`, `/api/projects/{projectId}/parts/{partId}/tasks/{taskId}` | Read, update, or delete a task |
| `POST`/`DELETE` | `/api/projects/{projectId}/references`, `.../references/{refId}` | Add or remove project reference links |

### Workshop, Dashboard, Lookups, Media & Admin
| Method | Endpoint | Description |
|---|---|---|
| `GET`/`POST` | `/api/tools` | List user's tools (all for Admin) or create a tool |
| `GET`/`PUT`/`DELETE` | `/api/tools/{toolId}` | Read, update, or delete a tool |
| `GET`/`POST` | `/api/materials` | List user's materials (all for Admin) or create a material |
| `GET`/`PUT`/`DELETE` | `/api/materials/{materialId}` | Read, update, or delete a material |
| `GET` | `/api/dashboard`, `/api/dashboard/{userId}` | Composite user dashboard (`{userId}` is Admin-only) |
| `GET` | `/api/lookups` | Retrieve all taxonomy lookup lists |
| `POST` | `/api/lookups/{category}` | Extend a lookup category (**Admin only**) |
| `POST` | `/api/images` | Upload an image via `multipart/form-data` |
| `GET` | `/api/admin/users` | List all users (**Admin only**) |
| `POST` | `/api/admin/users/{targetUserId}/promote` | Promote a Member to Admin (**Admin only**) |
| `GET` | `/api/status/{code}` | Standardized HTTP status code verification endpoint |

## Security & Repository Notes

- **Secrets:** `appsettings.json` contains development defaults for `JwtSettings:SecretKey` and OAuth client secrets. For production deployments, override these via environment variables, `dotnet user-secrets`, or a key vault.
- **`.gitignore`:** `Helpers/PasswordHasher.cs` and `Helpers/ImageNameHasher.cs` are excluded by `.gitignore` by project convention.
