using Cosplabuilder.Helpers;
using Cosplabuilder.Models;
using Cosplabuilder.Views.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using System.IdentityModel.Tokens.Jwt;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Cosplabuilder.Services
{
    public sealed class OAuthServiceResult<T>
    {
        public bool Succeeded { get; private init; }
        public int StatusCode { get; private init; }
        public T? Data { get; private init; }
        public OAuthErrorResponse? Error { get; private init; }

        public static OAuthServiceResult<T> Ok(T data, int statusCode = StatusCodes.Status200OK) => new()
        {
            Succeeded = true,
            StatusCode = statusCode,
            Data = data
        };

        public static OAuthServiceResult<T> Fail(string error, string description, int statusCode = StatusCodes.Status400BadRequest) => new()
        {
            Succeeded = false,
            StatusCode = statusCode,
            Error = new OAuthErrorResponse
            {
                Error = error,
                ErrorDescription = description
            }
        };
    }

    public class OAuthTokenService
    {
        public const string AccessTokenCookieName = "Cosplabuilder.AccessToken";
        public const string RefreshTokenCookieName = "Cosplabuilder.RefreshToken";

        private readonly AppDBContext _db;
        private readonly IConfiguration _config;
        private readonly IHttpClientFactory _httpClientFactory;
        private readonly ILogger<OAuthTokenService> _logger;

        public OAuthTokenService(
            AppDBContext db,
            IConfiguration config,
            IHttpClientFactory httpClientFactory,
            ILogger<OAuthTokenService> logger)
        {
            _db = db;
            _config = config;
            _httpClientFactory = httpClientFactory;
            _logger = logger;
        }

        public int AccessTokenExpirationMinutes =>
            Math.Max(1, _config.GetValue<int?>("JwtSettings:AccessTokenExpirationMinutes") ?? 15);

        public int RefreshTokenExpirationDays =>
            Math.Max(1, _config.GetValue<int?>("JwtSettings:RefreshTokenExpirationDays") ?? 7);

        public int AuthorizationCodeExpirationMinutes =>
            Math.Max(1, _config.GetValue<int?>("JwtSettings:AuthorizationCodeExpirationMinutes") ?? 5);

        public string JwtIssuer =>
            _config["JwtSettings:Issuer"] ?? "Cosplabuilder.AuthServer";

        public string JwtAudience =>
            _config["JwtSettings:Audience"] ?? "Cosplabuilder.Api";

        public string JwtSecretKey =>
            _config["JwtSettings:SecretKey"] ?? "Cosplabuilder-Fallback-SigningKey-Change-In-Production-2026!!";

        public static async System.Threading.Tasks.Task EnsureOAuthSchemaAndSeedAsync(AppDBContext db, IConfiguration config)
        {
            try
            {
                await db.Database.ExecuteSqlRawAsync(@"
                    CREATE TABLE IF NOT EXISTS `OAuthClient` (
                        `id_OAuthClient` INT NOT NULL AUTO_INCREMENT,
                        `ClientId` VARCHAR(64) NOT NULL,
                        `ClientSecretHash` VARCHAR(255) NULL,
                        `Name` VARCHAR(128) NOT NULL,
                        `IsConfidential` TINYINT(1) NOT NULL DEFAULT 0,
                        `AllowedGrantTypes` VARCHAR(255) NOT NULL,
                        `AllowedScopes` VARCHAR(512) NOT NULL,
                        `RedirectUris` VARCHAR(1024) NOT NULL,
                        `IsActive` TINYINT(1) NOT NULL DEFAULT 1,
                        `CreatedAtUtc` DATETIME NOT NULL,
                        PRIMARY KEY (`id_OAuthClient`),
                        UNIQUE KEY `UQ_OAuthClient_ClientId` (`ClientId`)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_lithuanian_ci;");

                await db.Database.ExecuteSqlRawAsync(@"
                    CREATE TABLE IF NOT EXISTS `OAuthAuthorizationCode` (
                        `id_OAuthAuthorizationCode` INT NOT NULL AUTO_INCREMENT,
                        `CodeHash` VARCHAR(128) NOT NULL,
                        `ClientId` VARCHAR(64) NOT NULL,
                        `fk_Userid_User` INT NOT NULL,
                        `RedirectUri` VARCHAR(512) NOT NULL,
                        `Scope` VARCHAR(512) NOT NULL,
                        `CodeChallenge` VARCHAR(128) NULL,
                        `CodeChallengeMethod` VARCHAR(16) NULL,
                        `ExpiresAtUtc` DATETIME NOT NULL,
                        `ConsumedAtUtc` DATETIME NULL,
                        PRIMARY KEY (`id_OAuthAuthorizationCode`),
                        UNIQUE KEY `UQ_OAuthAuthorizationCode_CodeHash` (`CodeHash`),
                        KEY `IX_OAuthAuthorizationCode_UserId` (`fk_Userid_User`),
                        CONSTRAINT `FK_OAuthAuthorizationCode_User` FOREIGN KEY (`fk_Userid_User`) REFERENCES `User` (`id_User`) ON DELETE CASCADE
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_lithuanian_ci;");

                await db.Database.ExecuteSqlRawAsync(@"
                    CREATE TABLE IF NOT EXISTS `RefreshToken` (
                        `id_RefreshToken` INT NOT NULL AUTO_INCREMENT,
                        `TokenHash` VARCHAR(128) NOT NULL,
                        `FamilyId` VARCHAR(64) NOT NULL,
                        `fk_Userid_User` INT NOT NULL,
                        `ClientId` VARCHAR(64) NOT NULL,
                        `Scope` VARCHAR(512) NOT NULL,
                        `AccessTokenJti` VARCHAR(64) NULL,
                        `AuthProvider` VARCHAR(32) NOT NULL DEFAULT 'local',
                        `CreatedAtUtc` DATETIME NOT NULL,
                        `ExpiresAtUtc` DATETIME NOT NULL,
                        `RevokedAtUtc` DATETIME NULL,
                        `RevokedReason` VARCHAR(128) NULL,
                        `ReplacedByTokenHash` VARCHAR(128) NULL,
                        PRIMARY KEY (`id_RefreshToken`),
                        UNIQUE KEY `UQ_RefreshToken_TokenHash` (`TokenHash`),
                        KEY `IX_RefreshToken_FamilyId` (`FamilyId`),
                        KEY `IX_RefreshToken_UserId` (`fk_Userid_User`),
                        CONSTRAINT `FK_RefreshToken_User` FOREIGN KEY (`fk_Userid_User`) REFERENCES `User` (`id_User`) ON DELETE CASCADE
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_lithuanian_ci;");

                await db.Database.ExecuteSqlRawAsync(@"
                    CREATE TABLE IF NOT EXISTS `RevokedAccessToken` (
                        `id_RevokedAccessToken` INT NOT NULL AUTO_INCREMENT,
                        `Jti` VARCHAR(64) NOT NULL,
                        `fk_Userid_User` INT NULL,
                        `RevokedAtUtc` DATETIME NOT NULL,
                        `ExpiresAtUtc` DATETIME NOT NULL,
                        `Reason` VARCHAR(128) NULL,
                        PRIMARY KEY (`id_RevokedAccessToken`),
                        UNIQUE KEY `UQ_RevokedAccessToken_Jti` (`Jti`)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_lithuanian_ci;");

                await db.Database.ExecuteSqlRawAsync(@"
                    CREATE TABLE IF NOT EXISTS `ExternalUserLogin` (
                        `id_ExternalUserLogin` INT NOT NULL AUTO_INCREMENT,
                        `fk_Userid_User` INT NOT NULL,
                        `Provider` VARCHAR(32) NOT NULL,
                        `ProviderSubject` VARCHAR(128) NOT NULL,
                        `ProviderEmail` VARCHAR(255) NULL,
                        `CreatedAtUtc` DATETIME NOT NULL,
                        PRIMARY KEY (`id_ExternalUserLogin`),
                        UNIQUE KEY `UQ_ExternalUserLogin_ProviderSubject` (`Provider`, `ProviderSubject`),
                        KEY `IX_ExternalUserLogin_UserId` (`fk_Userid_User`),
                        CONSTRAINT `FK_ExternalUserLogin_User` FOREIGN KEY (`fk_Userid_User`) REFERENCES `User` (`id_User`) ON DELETE CASCADE
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_lithuanian_ci;");

                string allScopes = string.Join(" ", OAuthScopes.AllSupported);
                string webSecret = config["OAuthSettings:WebClientSecret"] ?? "cosplabuilder-web-secret-2026";
                string postmanSecret = config["OAuthSettings:PostmanClientSecret"] ?? "cosplabuilder-postman-secret-2026";

                await UpsertClientAsync(db, new OAuthClient
                {
                    ClientId = "cosplabuilder-web",
                    ClientSecretHash = ComputeSha256Hex(webSecret),
                    Name = "Cosplabuilder Web Application",
                    IsConfidential = true,
                    AllowedGrantTypes = "authorization_code refresh_token password client_credentials external_token",
                    AllowedScopes = allScopes,
                    RedirectUris = "https://localhost:7003/oauth/callback http://localhost:5111/oauth/callback",
                    IsActive = true,
                    CreatedAtUtc = DateTime.UtcNow
                });

                await UpsertClientAsync(db, new OAuthClient
                {
                    ClientId = "cosplabuilder-mobile",
                    ClientSecretHash = null,
                    Name = "Cosplabuilder Mobile App (Public PKCE Client)",
                    IsConfidential = false,
                    AllowedGrantTypes = "authorization_code refresh_token password external_token",
                    AllowedScopes = allScopes,
                    RedirectUris = "cosplabuilder://oauth/callback https://localhost:7003/oauth/callback http://localhost:5111/oauth/callback",
                    IsActive = true,
                    CreatedAtUtc = DateTime.UtcNow
                });

                await UpsertClientAsync(db, new OAuthClient
                {
                    ClientId = "cosplabuilder-postman",
                    ClientSecretHash = ComputeSha256Hex(postmanSecret),
                    Name = "Cosplabuilder Postman & API Test Client",
                    IsConfidential = true,
                    AllowedGrantTypes = "authorization_code refresh_token password client_credentials external_token",
                    AllowedScopes = allScopes,
                    RedirectUris = "https://oauth.pstmn.io/v1/callback https://localhost:7003/oauth/callback http://localhost:5111/oauth/callback",
                    IsActive = true,
                    CreatedAtUtc = DateTime.UtcNow
                });

                await db.SaveChangesAsync();
            }
            catch
            {
                // Ignore if database connection is not yet ready
            }
        }

        private static async System.Threading.Tasks.Task UpsertClientAsync(AppDBContext db, OAuthClient seed)
        {
            var existing = await db.OAuthClients.FirstOrDefaultAsync(c => c.ClientId == seed.ClientId);
            if (existing == null)
            {
                db.OAuthClients.Add(seed);
            }
        }

        public static string ComputeSha256Hex(string input)
        {
            byte[] hash = SHA256.HashData(Encoding.UTF8.GetBytes(input));
            return Convert.ToHexString(hash).ToLowerInvariant();
        }

        public static string GenerateSecureRandomToken(int byteLength = 64)
        {
            byte[] bytes = RandomNumberGenerator.GetBytes(byteLength);
            return Base64UrlEncoder.Encode(bytes);
        }

        public string GenerateJwtAccessToken(
            User user,
            string clientId,
            string grantedScope,
            string authProvider,
            out string jti,
            out DateTime expiresAtUtc)
        {
            jti = Guid.NewGuid().ToString("N");
            DateTime nowUtc = DateTime.UtcNow;
            expiresAtUtc = nowUtc.AddMinutes(AccessTokenExpirationMinutes);

            string roleName = user.Type >= 1 ? UserRoles.Admin : UserRoles.Member;

            var claims = new List<Claim>
            {
                new(JwtRegisteredClaimNames.Sub, user.Id.ToString()),
                new("name", user.Username),
                new(JwtRegisteredClaimNames.Email, user.Email),
                new("role", roleName),
                new("user_type", user.Type.ToString()),
                new(JwtRegisteredClaimNames.Jti, jti),
                new("client_id", clientId),
                new("scope", grantedScope),
                new("auth_provider", authProvider),
                new("currency", user.Currency),
                new("language", user.Language),
                new("avatar_url", ImageNameHasher.ResolveImageUrl(user.AvatarImage?.FilePath) ?? string.Empty)
            };

            var signingKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(JwtSecretKey));
            var credentials = new SigningCredentials(signingKey, SecurityAlgorithms.HmacSha256);

            var tokenDescriptor = new SecurityTokenDescriptor
            {
                Subject = new ClaimsIdentity(claims, "Bearer", "name", "role"),
                Issuer = JwtIssuer,
                Audience = JwtAudience,
                IssuedAt = nowUtc,
                NotBefore = nowUtc,
                Expires = expiresAtUtc,
                SigningCredentials = credentials
            };

            var handler = new JwtSecurityTokenHandler();
            var token = handler.CreateToken(tokenDescriptor);
            return handler.WriteToken(token);
        }

        public string GenerateClientCredentialsJwt(OAuthClient client, string grantedScope, out DateTime expiresAtUtc)
        {
            string jti = Guid.NewGuid().ToString("N");
            DateTime nowUtc = DateTime.UtcNow;
            expiresAtUtc = nowUtc.AddMinutes(AccessTokenExpirationMinutes);

            var claims = new List<Claim>
            {
                new(JwtRegisteredClaimNames.Sub, $"client:{client.ClientId}"),
                new("name", client.Name),
                new("role", UserRoles.Guest),
                new(JwtRegisteredClaimNames.Jti, jti),
                new("client_id", client.ClientId),
                new("scope", grantedScope),
                new("auth_provider", "client_credentials")
            };

            var signingKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(JwtSecretKey));
            var credentials = new SigningCredentials(signingKey, SecurityAlgorithms.HmacSha256);

            var tokenDescriptor = new SecurityTokenDescriptor
            {
                Subject = new ClaimsIdentity(claims, "Bearer", "name", "role"),
                Issuer = JwtIssuer,
                Audience = JwtAudience,
                IssuedAt = nowUtc,
                NotBefore = nowUtc,
                Expires = expiresAtUtc,
                SigningCredentials = credentials
            };

            var handler = new JwtSecurityTokenHandler();
            return handler.WriteToken(handler.CreateToken(tokenDescriptor));
        }

        public async Task<OAuthTokenResponse> IssueTokenPairAsync(
            User user,
            string clientId,
            string? requestedScope = null,
            string authProvider = "local",
            string? familyId = null)
        {
            string effectiveScope = ResolveEffectiveScopeForUser(user, requestedScope);
            string jwt = GenerateJwtAccessToken(user, clientId, effectiveScope, authProvider, out string jti, out DateTime accessExpiresAtUtc);

            string? rawRefreshToken = null;
            bool includeRefresh = effectiveScope.Split(' ', StringSplitOptions.RemoveEmptyEntries)
                .Contains(OAuthScopes.OfflineAccess, StringComparer.Ordinal);

            if (includeRefresh)
            {
                rawRefreshToken = GenerateSecureRandomToken(64);
                string tokenHash = ComputeSha256Hex(rawRefreshToken);

                var refreshEntity = new RefreshToken
                {
                    TokenHash = tokenHash,
                    FamilyId = string.IsNullOrWhiteSpace(familyId) ? Guid.NewGuid().ToString("N") : familyId,
                    UserId = user.Id,
                    ClientId = clientId,
                    Scope = effectiveScope,
                    AccessTokenJti = jti,
                    AuthProvider = authProvider,
                    CreatedAtUtc = DateTime.UtcNow,
                    ExpiresAtUtc = DateTime.UtcNow.AddDays(RefreshTokenExpirationDays)
                };

                _db.RefreshTokens.Add(refreshEntity);
                await _db.SaveChangesAsync();
            }

            return new OAuthTokenResponse
            {
                AccessToken = jwt,
                TokenType = "Bearer",
                ExpiresIn = (int)Math.Max(1, (accessExpiresAtUtc - DateTime.UtcNow).TotalSeconds),
                RefreshToken = rawRefreshToken,
                Scope = effectiveScope,
                User = ToUserSummary(user)
            };
        }

        public async Task<OAuthServiceResult<OAuthClient>> ValidateClientAsync(
            string? clientId,
            string? clientSecret,
            string? grantType,
            bool requireSecretForConfidential = true)
        {
            if (string.IsNullOrWhiteSpace(clientId))
            {
                return OAuthServiceResult<OAuthClient>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Missing required parameter 'client_id'.",
                    StatusCodes.Status400BadRequest);
            }

            var client = await _db.OAuthClients.FirstOrDefaultAsync(c => c.ClientId == clientId.Trim() && c.IsActive);
            if (client == null)
            {
                return OAuthServiceResult<OAuthClient>.Fail(
                    OAuthErrorCodes.InvalidClient,
                    "Unknown or inactive OAuth 2.0 client.",
                    StatusCodes.Status401Unauthorized);
            }

            if (client.IsConfidential && requireSecretForConfidential)
            {
                if (string.IsNullOrWhiteSpace(clientSecret) || string.IsNullOrWhiteSpace(client.ClientSecretHash))
                {
                    return OAuthServiceResult<OAuthClient>.Fail(
                        OAuthErrorCodes.InvalidClient,
                        "Client authentication failed: 'client_secret' is required for confidential clients.",
                        StatusCodes.Status401Unauthorized);
                }

                string providedHash = ComputeSha256Hex(clientSecret);
                bool matches = CryptographicOperations.FixedTimeEquals(
                    Encoding.UTF8.GetBytes(providedHash),
                    Encoding.UTF8.GetBytes(client.ClientSecretHash));

                if (!matches)
                {
                    return OAuthServiceResult<OAuthClient>.Fail(
                        OAuthErrorCodes.InvalidClient,
                        "Client authentication failed: invalid client credentials.",
                        StatusCodes.Status401Unauthorized);
                }
            }

            if (!string.IsNullOrWhiteSpace(grantType))
            {
                var allowedGrants = client.AllowedGrantTypes
                    .Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

                if (!allowedGrants.Contains(grantType, StringComparer.Ordinal))
                {
                    return OAuthServiceResult<OAuthClient>.Fail(
                        OAuthErrorCodes.UnauthorizedClient,
                        $"Client '{client.ClientId}' is not authorized to use grant_type '{grantType}'.",
                        StatusCodes.Status400BadRequest);
                }
            }

            return OAuthServiceResult<OAuthClient>.Ok(client);
        }

        public OAuthServiceResult<string> ValidateRequestedScope(OAuthClient client, string? requestedScope, User? user = null)
        {
            if (string.IsNullOrWhiteSpace(requestedScope))
            {
                return OAuthServiceResult<string>.Ok(
                    user != null ? ResolveEffectiveScopeForUser(user, null) : "projects:read");
            }

            var requestedList = requestedScope
                .Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Distinct(StringComparer.Ordinal)
                .ToList();

            var clientAllowed = client.AllowedScopes
                .Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .ToHashSet(StringComparer.Ordinal);

            foreach (string scope in requestedList)
            {
                if (!OAuthScopes.AllSupported.Contains(scope) || !clientAllowed.Contains(scope))
                {
                    return OAuthServiceResult<string>.Fail(
                        OAuthErrorCodes.InvalidScope,
                        $"Requested scope '{scope}' is invalid, unknown, or exceeds client permissions.",
                        StatusCodes.Status400BadRequest);
                }

                if (scope == OAuthScopes.Admin && user != null && user.Type < 1)
                {
                    return OAuthServiceResult<string>.Fail(
                        OAuthErrorCodes.InvalidScope,
                        "Requested scope 'admin' requires Administrator role.",
                        StatusCodes.Status400BadRequest);
                }
            }

            return OAuthServiceResult<string>.Ok(string.Join(" ", requestedList));
        }

        public async Task<OAuthServiceResult<string>> CreateAuthorizationCodeAsync(
            OAuthClient client,
            User user,
            string redirectUri,
            string scope,
            string? codeChallenge,
            string? codeChallengeMethod)
        {
            if (!IsRedirectUriAllowed(client, redirectUri))
            {
                return OAuthServiceResult<string>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Invalid or unregistered 'redirect_uri' for this client.",
                    StatusCodes.Status400BadRequest);
            }

            var scopeCheck = ValidateRequestedScope(client, scope, user);
            if (!scopeCheck.Succeeded)
            {
                return OAuthServiceResult<string>.Fail(
                    scopeCheck.Error!.Error,
                    scopeCheck.Error.ErrorDescription ?? "Invalid scope.",
                    StatusCodes.Status400BadRequest);
            }

            if (!client.IsConfidential && string.IsNullOrWhiteSpace(codeChallenge))
            {
                return OAuthServiceResult<string>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Public clients must provide PKCE 'code_challenge'.",
                    StatusCodes.Status400BadRequest);
            }

            string method = string.IsNullOrWhiteSpace(codeChallengeMethod) ? "S256" : codeChallengeMethod.Trim();
            if (!string.IsNullOrWhiteSpace(codeChallenge) && method != "S256" && method != "plain")
            {
                return OAuthServiceResult<string>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Unsupported 'code_challenge_method'. Allowed values: S256, plain.",
                    StatusCodes.Status400BadRequest);
            }

            string rawCode = GenerateSecureRandomToken(32);
            var codeEntity = new OAuthAuthorizationCode
            {
                CodeHash = ComputeSha256Hex(rawCode),
                ClientId = client.ClientId,
                UserId = user.Id,
                RedirectUri = redirectUri.Trim(),
                Scope = scopeCheck.Data!,
                CodeChallenge = codeChallenge?.Trim(),
                CodeChallengeMethod = string.IsNullOrWhiteSpace(codeChallenge) ? null : method,
                ExpiresAtUtc = DateTime.UtcNow.AddMinutes(AuthorizationCodeExpirationMinutes)
            };

            _db.OAuthAuthorizationCodes.Add(codeEntity);
            await _db.SaveChangesAsync();

            return OAuthServiceResult<string>.Ok(rawCode);
        }

        public async Task<OAuthServiceResult<OAuthTokenResponse>> ExchangeAuthorizationCodeAsync(
            OAuthClient client,
            string? code,
            string? redirectUri,
            string? codeVerifier)
        {
            if (string.IsNullOrWhiteSpace(code) || string.IsNullOrWhiteSpace(redirectUri))
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Parameters 'code' and 'redirect_uri' are required for authorization_code grant.",
                    StatusCodes.Status400BadRequest);
            }

            string codeHash = ComputeSha256Hex(code.Trim());
            var authCode = await _db.OAuthAuthorizationCodes
                .Include(ac => ac.User)
                    .ThenInclude(u => u!.AvatarImage)
                .FirstOrDefaultAsync(ac => ac.CodeHash == codeHash);

            if (authCode == null || authCode.User == null)
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Authorization code is invalid.",
                    StatusCodes.Status400BadRequest);
            }

            if (authCode.ConsumedAtUtc.HasValue || DateTime.UtcNow >= authCode.ExpiresAtUtc)
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Authorization code has expired or was already used.",
                    StatusCodes.Status400BadRequest);
            }

            if (!string.Equals(authCode.ClientId, client.ClientId, StringComparison.Ordinal) ||
                !string.Equals(authCode.RedirectUri, redirectUri.Trim(), StringComparison.Ordinal))
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Authorization code does not match client_id or redirect_uri.",
                    StatusCodes.Status400BadRequest);
            }

            if (!string.IsNullOrWhiteSpace(authCode.CodeChallenge))
            {
                if (string.IsNullOrWhiteSpace(codeVerifier) ||
                    !VerifyPkce(codeVerifier.Trim(), authCode.CodeChallenge, authCode.CodeChallengeMethod))
                {
                    return OAuthServiceResult<OAuthTokenResponse>.Fail(
                        OAuthErrorCodes.InvalidGrant,
                        "PKCE 'code_verifier' validation failed.",
                        StatusCodes.Status400BadRequest);
                }
            }

            authCode.ConsumedAtUtc = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            var response = await IssueTokenPairAsync(authCode.User, client.ClientId, authCode.Scope, "local");
            return OAuthServiceResult<OAuthTokenResponse>.Ok(response);
        }

        public async Task<OAuthServiceResult<OAuthTokenResponse>> RotateRefreshTokenAsync(
            string rawRefreshToken,
            string clientId,
            string? requestedScope = null,
            OAuthClient? client = null)
        {
            if (string.IsNullOrWhiteSpace(rawRefreshToken))
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Missing required parameter 'refresh_token'.",
                    StatusCodes.Status400BadRequest);
            }

            string tokenHash = ComputeSha256Hex(rawRefreshToken.Trim());
            var existing = await _db.RefreshTokens
                .Include(rt => rt.User)
                    .ThenInclude(u => u!.AvatarImage)
                .FirstOrDefaultAsync(rt => rt.TokenHash == tokenHash);

            if (existing == null || existing.User == null)
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Refresh token is invalid.",
                    StatusCodes.Status400BadRequest);
            }

            if (!string.Equals(existing.ClientId, clientId, StringComparison.Ordinal))
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Refresh token was issued to a different client.",
                    StatusCodes.Status400BadRequest);
            }

            if (existing.IsRevoked)
            {
                // Refresh token reuse detection: if a rotated token is replayed, revoke the entire token family.
                if (!string.IsNullOrEmpty(existing.ReplacedByTokenHash))
                {
                    var familyTokens = await _db.RefreshTokens
                        .Where(rt => rt.FamilyId == existing.FamilyId && rt.RevokedAtUtc == null)
                        .ToListAsync();

                    foreach (var t in familyTokens)
                    {
                        t.RevokedAtUtc = DateTime.UtcNow;
                        t.RevokedReason = "Reuse detected in refresh token family";
                    }

                    await _db.SaveChangesAsync();
                    _logger.LogWarning("Refresh token reuse detected for User {UserId}, Family {FamilyId}. Revoked token family.", existing.UserId, existing.FamilyId);
                }

                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Refresh token has been revoked.",
                    StatusCodes.Status400BadRequest);
            }

            if (existing.IsExpired)
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    "Refresh token has expired. Please sign in again.",
                    StatusCodes.Status400BadRequest);
            }

            string effectiveScope = existing.Scope;
            if (!string.IsNullOrWhiteSpace(requestedScope))
            {
                var origScopes = existing.Scope.Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.Ordinal);
                var reqScopes = requestedScope.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                foreach (string s in reqScopes)
                {
                    if (!OAuthScopes.AllSupported.Contains(s) || !origScopes.Contains(s))
                    {
                        return OAuthServiceResult<OAuthTokenResponse>.Fail(
                            OAuthErrorCodes.InvalidScope,
                            $"Requested scope '{s}' exceeds the scope granted by the original refresh token.",
                            StatusCodes.Status400BadRequest);
                    }
                }

                if (client != null)
                {
                    var clientCheck = ValidateRequestedScope(client, requestedScope, existing.User);
                    if (!clientCheck.Succeeded)
                    {
                        return OAuthServiceResult<OAuthTokenResponse>.Fail(
                            clientCheck.Error!.Error,
                            clientCheck.Error.ErrorDescription ?? "Invalid scope.",
                            StatusCodes.Status400BadRequest);
                    }
                }

                effectiveScope = string.Join(" ", reqScopes.Distinct(StringComparer.Ordinal));
            }

            // Revoke previous access token jti (if still valid) and rotate refresh token
            if (!string.IsNullOrWhiteSpace(existing.AccessTokenJti))
            {
                await RevokeAccessTokenJtiAsync(
                    existing.AccessTokenJti,
                    existing.UserId,
                    DateTime.UtcNow.AddMinutes(AccessTokenExpirationMinutes),
                    "Rotated by refresh token");
            }

            string newScopeWithOffline = effectiveScope.Contains(OAuthScopes.OfflineAccess, StringComparison.Ordinal)
                ? effectiveScope
                : $"{effectiveScope} {OAuthScopes.OfflineAccess}".Trim();

            var newTokenResponse = await IssueTokenPairAsync(
                existing.User,
                existing.ClientId,
                newScopeWithOffline,
                existing.AuthProvider,
                existing.FamilyId);

            existing.RevokedAtUtc = DateTime.UtcNow;
            existing.RevokedReason = "Rotated";
            existing.ReplacedByTokenHash = newTokenResponse.RefreshToken != null
                ? ComputeSha256Hex(newTokenResponse.RefreshToken)
                : null;

            await _db.SaveChangesAsync();

            return OAuthServiceResult<OAuthTokenResponse>.Ok(newTokenResponse);
        }

        public async Task<OAuthServiceResult<OAuthTokenResponse>> AuthenticateExternalProviderAsync(
            string provider,
            string externalToken,
            string clientId,
            string? requestedScope = null)
        {
            if (string.IsNullOrWhiteSpace(provider) || string.IsNullOrWhiteSpace(externalToken))
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidRequest,
                    "Both 'provider' and 'external_token' (or 'token') are required.",
                    StatusCodes.Status400BadRequest);
            }

            string normalizedProvider = provider.Trim().ToLowerInvariant();
            (bool valid, string? subject, string? email, string? displayName, string? failureReason) = normalizedProvider switch
            {
                "google" => await VerifyGoogleIdTokenAsync(externalToken.Trim()),
                "github" => await VerifyGitHubAccessTokenAsync(externalToken.Trim()),
                "discord" => await VerifyDiscordAccessTokenAsync(externalToken.Trim()),
                _ => (false, null, null, null, $"Unsupported external identity provider '{provider}'. Supported: google, github, discord.")
            };

            if (!valid || string.IsNullOrWhiteSpace(subject))
            {
                return OAuthServiceResult<OAuthTokenResponse>.Fail(
                    OAuthErrorCodes.InvalidGrant,
                    failureReason ?? "External provider token verification failed.",
                    StatusCodes.Status400BadRequest);
            }

            var externalLink = await _db.ExternalUserLogins
                .Include(e => e.User)
                    .ThenInclude(u => u!.AvatarImage)
                .FirstOrDefaultAsync(e => e.Provider == normalizedProvider && e.ProviderSubject == subject);

            User? user = externalLink?.User;
            if (user == null)
            {
                if (!string.IsNullOrWhiteSpace(email))
                {
                    user = await _db.Users
                        .Include(u => u.AvatarImage)
                        .FirstOrDefaultAsync(u => u.Email == email);
                }

                if (user == null)
                {
                    string safeEmail = string.IsNullOrWhiteSpace(email)
                        ? $"{normalizedProvider}_{subject}@external.cosplabuilder.local"
                        : email.Trim();

                    string candidateUsername = SanitizeUsername(displayName ?? safeEmail.Split('@')[0]);
                    string uniqueUsername = await EnsureUniqueUsernameAsync(candidateUsername);

                    user = new User
                    {
                        Username = uniqueUsername,
                        Email = safeEmail,
                        PasswordHashed = PasswordHasher.HashPassword(GenerateSecureRandomToken(32)),
                        Type = 0, // External users always start as Member
                        Language = "English",
                        Currency = "EUR"
                    };

                    _db.Users.Add(user);
                    await _db.SaveChangesAsync();
                }

                _db.ExternalUserLogins.Add(new ExternalUserLogin
                {
                    UserId = user.Id,
                    Provider = normalizedProvider,
                    ProviderSubject = subject,
                    ProviderEmail = email,
                    CreatedAtUtc = DateTime.UtcNow
                });
                await _db.SaveChangesAsync();
            }

            var response = await IssueTokenPairAsync(user, clientId, requestedScope, normalizedProvider);
            return OAuthServiceResult<OAuthTokenResponse>.Ok(response);
        }

        public async System.Threading.Tasks.Task RevokeSessionTokensAsync(
            int? userId,
            string? accessTokenJti,
            DateTime? accessTokenExpiresAtUtc,
            string? rawRefreshToken,
            bool revokeAllForUser = false,
            string reason = "User logout")
        {
            if (!string.IsNullOrWhiteSpace(accessTokenJti))
            {
                await RevokeAccessTokenJtiAsync(
                    accessTokenJti,
                    userId,
                    accessTokenExpiresAtUtc ?? DateTime.UtcNow.AddMinutes(AccessTokenExpirationMinutes),
                    reason);
            }

            if (!string.IsNullOrWhiteSpace(rawRefreshToken))
            {
                string hash = ComputeSha256Hex(rawRefreshToken.Trim());
                var rt = await _db.RefreshTokens.FirstOrDefaultAsync(t => t.TokenHash == hash);
                if (rt != null)
                {
                    if (!string.IsNullOrWhiteSpace(rt.AccessTokenJti))
                    {
                        await RevokeAccessTokenJtiAsync(
                            rt.AccessTokenJti,
                            rt.UserId,
                            DateTime.UtcNow.AddMinutes(AccessTokenExpirationMinutes),
                            reason);
                    }

                    var familyTokens = await _db.RefreshTokens
                        .Where(t => t.FamilyId == rt.FamilyId && t.RevokedAtUtc == null)
                        .ToListAsync();

                    foreach (var item in familyTokens)
                    {
                        item.RevokedAtUtc = DateTime.UtcNow;
                        item.RevokedReason = reason;
                    }
                }
            }

            if (revokeAllForUser && userId.HasValue)
            {
                var allActive = await _db.RefreshTokens
                    .Where(t => t.UserId == userId.Value && t.RevokedAtUtc == null)
                    .ToListAsync();

                foreach (var item in allActive)
                {
                    item.RevokedAtUtc = DateTime.UtcNow;
                    item.RevokedReason = reason;
                    if (!string.IsNullOrWhiteSpace(item.AccessTokenJti))
                    {
                        await RevokeAccessTokenJtiAsync(
                            item.AccessTokenJti,
                            userId,
                            DateTime.UtcNow.AddMinutes(AccessTokenExpirationMinutes),
                            reason);
                    }
                }
            }

            await _db.SaveChangesAsync();
        }

        public async Task<bool> IsAccessTokenRevokedAsync(string jti)
        {
            if (string.IsNullOrWhiteSpace(jti))
            {
                return true;
            }

            return await _db.RevokedAccessTokens.AsNoTracking().AnyAsync(r => r.Jti == jti);
        }

        public async System.Threading.Tasks.Task RevokeAccessTokenJtiAsync(
            string jti,
            int? userId,
            DateTime expiresAtUtc,
            string reason)
        {
            if (string.IsNullOrWhiteSpace(jti))
            {
                return;
            }

            bool exists = await _db.RevokedAccessTokens.AnyAsync(r => r.Jti == jti);
            if (!exists)
            {
                _db.RevokedAccessTokens.Add(new RevokedAccessToken
                {
                    Jti = jti,
                    UserId = userId,
                    RevokedAtUtc = DateTime.UtcNow,
                    ExpiresAtUtc = expiresAtUtc,
                    Reason = reason
                });
                await _db.SaveChangesAsync();
            }
        }

        public ClaimsPrincipal? ValidateJwtPrincipal(string jwtToken)
        {
            try
            {
                var handler = new JwtSecurityTokenHandler { MapInboundClaims = false };
                var validationParams = new TokenValidationParameters
                {
                    ValidateIssuerSigningKey = true,
                    IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(JwtSecretKey)),
                    ValidateIssuer = true,
                    ValidIssuer = JwtIssuer,
                    ValidateAudience = true,
                    ValidAudience = JwtAudience,
                    ValidateLifetime = true,
                    ClockSkew = TimeSpan.FromSeconds(30),
                    NameClaimType = "name",
                    RoleClaimType = "role"
                };

                return handler.ValidateToken(jwtToken, validationParams, out _);
            }
            catch
            {
                return null;
            }
        }

        public void SetAuthCookies(HttpResponse response, OAuthTokenResponse tokens)
        {
            var accessOptions = new CookieOptions
            {
                HttpOnly = true,
                Secure = true,
                SameSite = SameSiteMode.Lax,
                Path = "/",
                Expires = DateTimeOffset.UtcNow.AddSeconds(tokens.ExpiresIn)
            };
            response.Cookies.Append(AccessTokenCookieName, tokens.AccessToken, accessOptions);

            if (!string.IsNullOrWhiteSpace(tokens.RefreshToken))
            {
                var refreshOptions = new CookieOptions
                {
                    HttpOnly = true,
                    Secure = true,
                    SameSite = SameSiteMode.Lax,
                    Path = "/",
                    Expires = DateTimeOffset.UtcNow.AddDays(RefreshTokenExpirationDays)
                };
                response.Cookies.Append(RefreshTokenCookieName, tokens.RefreshToken, refreshOptions);
            }
        }

        public void ClearAuthCookies(HttpResponse response)
        {
            var expiredOptions = new CookieOptions
            {
                HttpOnly = true,
                Secure = true,
                SameSite = SameSiteMode.Lax,
                Path = "/"
            };
            response.Cookies.Delete(AccessTokenCookieName, expiredOptions);
            response.Cookies.Delete(RefreshTokenCookieName, expiredOptions);
        }

        public static bool IsRedirectUriAllowed(OAuthClient client, string? redirectUri)
        {
            if (string.IsNullOrWhiteSpace(redirectUri))
            {
                return false;
            }

            var allowed = client.RedirectUris
                .Split(new[] { ' ', '\n', '\r', ',' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

            return allowed.Contains(redirectUri.Trim(), StringComparer.Ordinal);
        }

        public static OAuthUserSummary ToUserSummary(User user) => new()
        {
            Id = user.Id,
            Username = user.Username,
            Email = user.Email,
            Role = user.Type >= 1 ? UserRoles.Admin : UserRoles.Member,
            Language = user.Language,
            Currency = user.Currency,
            AvatarUrl = ImageNameHasher.ResolveImageUrl(user.AvatarImage?.FilePath)
        };

        private static string ResolveEffectiveScopeForUser(User user, string? requestedScope)
        {
            if (!string.IsNullOrWhiteSpace(requestedScope))
            {
                return requestedScope.Trim();
            }

            return user.Type >= 1 ? OAuthScopes.DefaultAdminScope : OAuthScopes.DefaultMemberScope;
        }

        private static bool VerifyPkce(string codeVerifier, string codeChallenge, string? method)
        {
            if (string.Equals(method, "plain", StringComparison.OrdinalIgnoreCase))
            {
                return CryptographicOperations.FixedTimeEquals(
                    Encoding.UTF8.GetBytes(codeVerifier),
                    Encoding.UTF8.GetBytes(codeChallenge));
            }

            byte[] hash = SHA256.HashData(Encoding.ASCII.GetBytes(codeVerifier));
            string computedChallenge = Base64UrlEncoder.Encode(hash);
            return CryptographicOperations.FixedTimeEquals(
                Encoding.ASCII.GetBytes(computedChallenge),
                Encoding.ASCII.GetBytes(codeChallenge));
        }

        private async Task<(bool Valid, string? Subject, string? Email, string? Name, string? Error)> VerifyGoogleIdTokenAsync(string idToken)
        {
            try
            {
                string endpoint = _config["ExternalAuth:Google:TokenInfoEndpoint"] ?? "https://oauth2.googleapis.com/tokeninfo";
                var client = _httpClientFactory.CreateClient();
                using var resp = await client.GetAsync($"{endpoint}?id_token={Uri.EscapeDataString(idToken)}");
                if (!resp.IsSuccessStatusCode)
                {
                    return (false, null, null, null, "Google rejected the provided ID token.");
                }

                string json = await resp.Content.ReadAsStringAsync();
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;

                string? sub = root.TryGetProperty("sub", out var subEl) ? subEl.GetString() : null;
                string? email = root.TryGetProperty("email", out var emEl) ? emEl.GetString() : null;
                string? name = root.TryGetProperty("name", out var nmEl) ? nmEl.GetString() : null;
                string? aud = root.TryGetProperty("aud", out var audEl) ? audEl.GetString() : null;

                string? configuredClientId = _config["ExternalAuth:Google:ClientId"];
                if (!string.IsNullOrWhiteSpace(configuredClientId) &&
                    !string.Equals(aud, configuredClientId, StringComparison.Ordinal))
                {
                    return (false, null, null, null, "Google ID token audience does not match configured Google ClientId.");
                }

                return (!string.IsNullOrWhiteSpace(sub), sub, email, name, null);
            }
            catch (Exception ex)
            {
                return (false, null, null, null, $"Google token verification error: {ex.Message}");
            }
        }

        private async Task<(bool Valid, string? Subject, string? Email, string? Name, string? Error)> VerifyGitHubAccessTokenAsync(string accessToken)
        {
            try
            {
                string endpoint = _config["ExternalAuth:GitHub:UserInfoEndpoint"] ?? "https://api.github.com/user";
                var client = _httpClientFactory.CreateClient();
                using var req = new HttpRequestMessage(HttpMethod.Get, endpoint);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
                req.Headers.UserAgent.ParseAdd("Cosplabuilder-OAuth2/1.0");

                using var resp = await client.SendAsync(req);
                if (!resp.IsSuccessStatusCode)
                {
                    return (false, null, null, null, "GitHub rejected the provided access token.");
                }

                string json = await resp.Content.ReadAsStringAsync();
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;

                string? id = root.TryGetProperty("id", out var idEl) ? idEl.ToString() : null;
                string? login = root.TryGetProperty("login", out var loginEl) ? loginEl.GetString() : null;
                string? email = root.TryGetProperty("email", out var emailEl) ? emailEl.GetString() : null;

                return (!string.IsNullOrWhiteSpace(id), id, email, login, null);
            }
            catch (Exception ex)
            {
                return (false, null, null, null, $"GitHub token verification error: {ex.Message}");
            }
        }

        private async Task<(bool Valid, string? Subject, string? Email, string? Name, string? Error)> VerifyDiscordAccessTokenAsync(string accessToken)
        {
            try
            {
                string endpoint = _config["ExternalAuth:Discord:UserInfoEndpoint"] ?? "https://discord.com/api/users/@me";
                var client = _httpClientFactory.CreateClient();
                using var req = new HttpRequestMessage(HttpMethod.Get, endpoint);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

                using var resp = await client.SendAsync(req);
                if (!resp.IsSuccessStatusCode)
                {
                    return (false, null, null, null, "Discord rejected the provided access token.");
                }

                string json = await resp.Content.ReadAsStringAsync();
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;

                string? id = root.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
                string? username = root.TryGetProperty("username", out var nameEl) ? nameEl.GetString() : null;
                string? email = root.TryGetProperty("email", out var emailEl) ? emailEl.GetString() : null;

                return (!string.IsNullOrWhiteSpace(id), id, email, username, null);
            }
            catch (Exception ex)
            {
                return (false, null, null, null, $"Discord token verification error: {ex.Message}");
            }
        }

        private static string SanitizeUsername(string raw)
        {
            var sb = new StringBuilder();
            foreach (char ch in raw)
            {
                if (char.IsLetterOrDigit(ch) || ch == '_' || ch == '-')
                {
                    sb.Append(ch);
                }
            }

            string result = sb.ToString();
            if (result.Length < 3)
            {
                result = $"cosplayer_{RandomNumberGenerator.GetInt32(1000, 9999)}";
            }

            return result.Length > 26 ? result[..26] : result;
        }

        private async Task<string> EnsureUniqueUsernameAsync(string baseName)
        {
            string candidate = baseName;
            int suffix = 1;
            while (await _db.Users.AnyAsync(u => u.Username == candidate))
            {
                string s = $"_{suffix++}";
                int maxBase = Math.Max(3, 32 - s.Length);
                candidate = (baseName.Length > maxBase ? baseName[..maxBase] : baseName) + s;
            }
            return candidate;
        }
    }
}
