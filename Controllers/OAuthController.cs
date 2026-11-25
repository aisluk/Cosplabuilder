using Cosplabuilder.Helpers;
using Cosplabuilder.Models;
using Cosplabuilder.Services;
using Cosplabuilder.Views.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using System.Text.Json;

namespace Cosplabuilder.Controllers
{
    public class OAuthController : Controller
    {
        private static readonly HashSet<string> SupportedGrantTypes = new(StringComparer.Ordinal)
        {
            OAuthGrantTypes.AuthorizationCode,
            OAuthGrantTypes.RefreshToken,
            OAuthGrantTypes.Password,
            OAuthGrantTypes.ClientCredentials,
            OAuthGrantTypes.ExternalToken
        };

        private readonly AppDBContext _db;
        private readonly OAuthTokenService _oauthService;
        private readonly EmailService _emailService;

        public OAuthController(
            AppDBContext db,
            OAuthTokenService oauthService,
            EmailService emailService)
        {
            _db = db;
            _oauthService = oauthService;
            _emailService = emailService;
        }

        [HttpGet("/.well-known/oauth-authorization-server")]
        public IActionResult DiscoveryMetadata()
        {
            string baseUrl = $"{Request.Scheme}://{Request.Host}";
            return Ok(new
            {
                issuer = _oauthService.JwtIssuer,
                authorization_endpoint = $"{baseUrl}/oauth/authorize",
                token_endpoint = $"{baseUrl}/oauth/token",
                revocation_endpoint = $"{baseUrl}/oauth/revoke",
                introspection_endpoint = $"{baseUrl}/oauth/introspect",
                registration_endpoint = $"{baseUrl}/api/auth/register",
                response_types_supported = new[] { "code" },
                grant_types_supported = SupportedGrantTypes.ToArray(),
                token_endpoint_auth_methods_supported = new[] { "client_secret_basic", "client_secret_post", "none" },
                code_challenge_methods_supported = new[] { "S256", "plain" },
                scopes_supported = OAuthScopes.AllSupported.ToArray(),
                external_providers_supported = new[] { "google", "discord" }
            });
        }

        [HttpGet("/oauth/authorize")]
        public async Task<IActionResult> Authorize(
            [FromQuery(Name = "response_type")] string? responseType,
            [FromQuery(Name = "client_id")] string? clientId,
            [FromQuery(Name = "redirect_uri")] string? redirectUri,
            [FromQuery(Name = "scope")] string? scope = null,
            [FromQuery(Name = "state")] string? state = null,
            [FromQuery(Name = "code_challenge")] string? codeChallenge = null,
            [FromQuery(Name = "code_challenge_method")] string? codeChallengeMethod = null)
        {
            var clientCheck = await _oauthService.ValidateClientAsync(clientId, null, OAuthGrantTypes.AuthorizationCode, requireSecretForConfidential: false);
            if (!clientCheck.Succeeded)
            {
                return OAuthErrorResult(clientCheck.StatusCode, clientCheck.Error!);
            }

            var client = clientCheck.Data!;
            if (!OAuthTokenService.IsRedirectUriAllowed(client, redirectUri))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Missing or unregistered 'redirect_uri' for this client."
                });
            }

            if (!string.Equals(responseType, "code", StringComparison.Ordinal))
            {
                return RedirectWithOAuthError(redirectUri!, OAuthErrorCodes.UnsupportedResponseType, "Only response_type=code is supported.", state);
            }

            if (!UserAccess.IsAuthenticated(User))
            {
                string returnUrl = Request.Path + Request.QueryString;
                return RedirectToAction("Index", "Login", new { returnUrl });
            }

            int? userId = UserAccess.GetUserId(User);
            var user = userId.HasValue ? await _db.Users.FirstOrDefaultAsync(u => u.Id == userId.Value) : null;
            if (user == null)
            {
                string returnUrl = Request.Path + Request.QueryString;
                return RedirectToAction("Index", "Login", new { returnUrl });
            }

            var scopeCheck = _oauthService.ValidateRequestedScope(client, scope, user);
            if (!scopeCheck.Succeeded)
            {
                return RedirectWithOAuthError(redirectUri!, scopeCheck.Error!.Error, scopeCheck.Error.ErrorDescription, state);
            }

            if (!client.IsConfidential && string.IsNullOrWhiteSpace(codeChallenge))
            {
                return RedirectWithOAuthError(redirectUri!, OAuthErrorCodes.InvalidRequest, "Public clients must include PKCE 'code_challenge'.", state);
            }

            ViewData["ClientId"] = client.ClientId;
            ViewData["ClientName"] = client.Name;
            ViewData["RedirectUri"] = redirectUri;
            ViewData["Scope"] = scopeCheck.Data;
            ViewData["State"] = state;
            ViewData["CodeChallenge"] = codeChallenge;
            ViewData["CodeChallengeMethod"] = string.IsNullOrWhiteSpace(codeChallengeMethod) ? "S256" : codeChallengeMethod;
            ViewData["Username"] = user.Username;
            ViewData["UserRole"] = user.RoleName;

            return View();
        }

        [HttpPost("/oauth/authorize")]
        public async Task<IActionResult> AuthorizeConfirm(
            string clientId,
            string redirectUri,
            string scope,
            string? state,
            string? codeChallenge,
            string? codeChallengeMethod,
            string decision)
        {
            var clientCheck = await _oauthService.ValidateClientAsync(clientId, null, OAuthGrantTypes.AuthorizationCode, requireSecretForConfidential: false);
            if (!clientCheck.Succeeded)
            {
                return OAuthErrorResult(clientCheck.StatusCode, clientCheck.Error!);
            }

            var client = clientCheck.Data!;
            if (!OAuthTokenService.IsRedirectUriAllowed(client, redirectUri))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Invalid 'redirect_uri'."
                });
            }

            if (!string.Equals(decision, "approve", StringComparison.OrdinalIgnoreCase))
            {
                return RedirectWithOAuthError(redirectUri, OAuthErrorCodes.AccessDenied, "The resource owner denied the request.", state);
            }

            int? userId = UserAccess.GetUserId(User);
            var user = userId.HasValue ? await _db.Users.FirstOrDefaultAsync(u => u.Id == userId.Value) : null;
            if (user == null)
            {
                return RedirectWithOAuthError(redirectUri, OAuthErrorCodes.AccessDenied, "User is not authenticated.", state);
            }

            var codeResult = await _oauthService.CreateAuthorizationCodeAsync(
                client,
                user,
                redirectUri,
                scope,
                codeChallenge,
                codeChallengeMethod);

            if (!codeResult.Succeeded)
            {
                return RedirectWithOAuthError(redirectUri, codeResult.Error!.Error, codeResult.Error.ErrorDescription, state);
            }

            var queryParams = new Dictionary<string, string?> { ["code"] = codeResult.Data! };
            if (!string.IsNullOrWhiteSpace(state))
            {
                queryParams["state"] = state;
            }

            return Redirect(QueryHelpers.AddQueryString(redirectUri, queryParams));
        }

        [HttpGet("/oauth/callback")]
        public IActionResult OAuthCallbackPreview([FromQuery] string? code = null, [FromQuery] string? state = null, [FromQuery] string? error = null, [FromQuery(Name = "error_description")] string? errorDescription = null)
        {
            if (!string.IsNullOrWhiteSpace(error))
            {
                return BadRequest(new OAuthErrorResponse
                {
                    Error = error,
                    ErrorDescription = errorDescription
                });
            }

            return Ok(new
            {
                message = "Authorization code received. Exchange this code at POST /oauth/token with grant_type=authorization_code and your PKCE code_verifier.",
                code,
                state
            });
        }

        [HttpPost("/oauth/token")]
        public async Task<IActionResult> Token()
        {
            Response.Headers.CacheControl = "no-store";
            Response.Headers.Pragma = "no-cache";

            OAuthTokenRequest? req = await ReadTokenRequestAsync();
            if (req == null || string.IsNullOrWhiteSpace(req.GrantType))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Missing required parameter 'grant_type'."
                });
            }

            string grantType = req.GrantType.Trim();
            if (!SupportedGrantTypes.Contains(grantType))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.UnsupportedGrantType,
                    ErrorDescription = $"Grant type '{grantType}' is not supported. Supported: {string.Join(", ", SupportedGrantTypes)}."
                });
            }

            (string? headerClientId, string? headerClientSecret) = ParseBasicAuthHeader();
            string? clientId = !string.IsNullOrWhiteSpace(headerClientId) ? headerClientId : req.ClientId;
            string? clientSecret = !string.IsNullOrWhiteSpace(headerClientSecret) ? headerClientSecret : req.ClientSecret;

            var clientCheck = await _oauthService.ValidateClientAsync(clientId, clientSecret, grantType, requireSecretForConfidential: true);
            if (!clientCheck.Succeeded)
            {
                return OAuthErrorResult(clientCheck.StatusCode, clientCheck.Error!);
            }

            var client = clientCheck.Data!;

            switch (grantType)
            {
                case OAuthGrantTypes.AuthorizationCode:
                {
                    var result = await _oauthService.ExchangeAuthorizationCodeAsync(client, req.Code, req.RedirectUri, req.CodeVerifier);
                    return result.Succeeded
                        ? StatusCode(result.StatusCode, result.Data)
                        : OAuthErrorResult(result.StatusCode, result.Error!);
                }

                case OAuthGrantTypes.RefreshToken:
                {
                    var result = await _oauthService.RotateRefreshTokenAsync(req.RefreshToken ?? string.Empty, client.ClientId, req.Scope, client);
                    return result.Succeeded
                        ? StatusCode(result.StatusCode, result.Data)
                        : OAuthErrorResult(result.StatusCode, result.Error!);
                }

                case OAuthGrantTypes.Password:
                {
                    if (string.IsNullOrWhiteSpace(req.Username) || string.IsNullOrWhiteSpace(req.Password))
                    {
                        return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                        {
                            Error = OAuthErrorCodes.InvalidRequest,
                            ErrorDescription = "Parameters 'username' and 'password' are required for grant_type=password."
                        });
                    }

                    var preScopeCheck = _oauthService.ValidateRequestedScope(client, req.Scope, user: null);
                    if (!preScopeCheck.Succeeded)
                    {
                        return OAuthErrorResult(preScopeCheck.StatusCode, preScopeCheck.Error!);
                    }

                    string normalized = req.Username.Trim();
                    var user = await _db.Users
                        .Include(u => u.AvatarImage)
                        .FirstOrDefaultAsync(u => u.Username == normalized || u.Email == normalized);

                    if (user == null || !PasswordHasher.VerifyPassword(req.Password, user.PasswordHashed))
                    {
                        return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                        {
                            Error = OAuthErrorCodes.InvalidGrant,
                            ErrorDescription = "Invalid username/email or password."
                        });
                    }

                    var scopeCheck = _oauthService.ValidateRequestedScope(client, req.Scope, user);
                    if (!scopeCheck.Succeeded)
                    {
                        return OAuthErrorResult(scopeCheck.StatusCode, scopeCheck.Error!);
                    }

                    var tokens = await _oauthService.IssueTokenPairAsync(user, client.ClientId, scopeCheck.Data, "local");
                    return Ok(tokens);
                }

                case OAuthGrantTypes.ClientCredentials:
                {
                    if (!client.IsConfidential)
                    {
                        return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                        {
                            Error = OAuthErrorCodes.UnauthorizedClient,
                            ErrorDescription = "Public clients cannot use client_credentials grant."
                        });
                    }

                    var scopeCheck = _oauthService.ValidateRequestedScope(client, req.Scope ?? OAuthScopes.ProjectsRead, user: null);
                    if (!scopeCheck.Succeeded)
                    {
                        return OAuthErrorResult(scopeCheck.StatusCode, scopeCheck.Error!);
                    }

                    if (scopeCheck.Data!.Split(' ').Contains(OAuthScopes.Admin))
                    {
                        return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                        {
                            Error = OAuthErrorCodes.InvalidScope,
                            ErrorDescription = "Scope 'admin' cannot be issued via client_credentials."
                        });
                    }

                    string jwt = _oauthService.GenerateClientCredentialsJwt(client, scopeCheck.Data, out DateTime expiresAtUtc);
                    return Ok(new OAuthTokenResponse
                    {
                        AccessToken = jwt,
                        TokenType = "Bearer",
                        ExpiresIn = (int)Math.Max(1, (expiresAtUtc - DateTime.UtcNow).TotalSeconds),
                        RefreshToken = null,
                        Scope = scopeCheck.Data
                    });
                }

                case OAuthGrantTypes.ExternalToken:
                {
                    if (string.IsNullOrWhiteSpace(req.Provider) || string.IsNullOrWhiteSpace(req.ExternalToken))
                    {
                        return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                        {
                            Error = OAuthErrorCodes.InvalidRequest,
                            ErrorDescription = "Parameters 'provider' and 'external_token' are required for grant_type=external_token."
                        });
                    }

                    var scopeCheck = _oauthService.ValidateRequestedScope(client, req.Scope, user: null);
                    if (!scopeCheck.Succeeded)
                    {
                        return OAuthErrorResult(scopeCheck.StatusCode, scopeCheck.Error!);
                    }

                    var result = await _oauthService.AuthenticateExternalProviderAsync(req.Provider, req.ExternalToken, client.ClientId, scopeCheck.Data);
                    return result.Succeeded
                        ? StatusCode(result.StatusCode, result.Data)
                        : OAuthErrorResult(result.StatusCode, result.Error!);
                }

                default:
                    return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                    {
                        Error = OAuthErrorCodes.UnsupportedGrantType,
                        ErrorDescription = $"Unsupported grant_type '{grantType}'."
                    });
            }
        }

        [HttpPost("/oauth/revoke")]
        public async Task<IActionResult> Revoke()
        {
            OAuthRevokeRequest? req = await ReadGenericRequestAsync<OAuthRevokeRequest>();
            if (req == null || string.IsNullOrWhiteSpace(req.Token))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Missing required parameter 'token'."
                });
            }

            (string? headerClientId, string? headerClientSecret) = ParseBasicAuthHeader();
            string? clientId = !string.IsNullOrWhiteSpace(headerClientId) ? headerClientId : req.ClientId;
            string? clientSecret = !string.IsNullOrWhiteSpace(headerClientSecret) ? headerClientSecret : req.ClientSecret;

            if (!string.IsNullOrWhiteSpace(clientId))
            {
                var clientCheck = await _oauthService.ValidateClientAsync(clientId, clientSecret, null, requireSecretForConfidential: true);
                if (!clientCheck.Succeeded)
                {
                    return OAuthErrorResult(clientCheck.StatusCode, clientCheck.Error!);
                }
            }

            string token = req.Token.Trim();
            if (string.Equals(req.TokenTypeHint, "access_token", StringComparison.OrdinalIgnoreCase) || token.Contains('.'))
            {
                var principal = _oauthService.ValidateJwtPrincipal(token);
                if (principal != null)
                {
                    string? jti = UserAccess.GetTokenJti(principal);
                    int? uid = UserAccess.GetUserId(principal);
                    DateTime? exp = UserAccess.GetTokenExpirationUtc(principal);
                    await _oauthService.RevokeSessionTokensAsync(uid, jti, exp, null, false, "OAuth2 /oauth/revoke");
                }
            }
            else
            {
                await _oauthService.RevokeSessionTokensAsync(null, null, null, token, false, "OAuth2 /oauth/revoke");
            }

            // Per RFC 7009 Section 2.2, revocation endpoint returns 200 OK even if token was already invalid/revoked
            return Ok(new { revoked = true });
        }

        [HttpPost("/oauth/introspect")]
        public async Task<IActionResult> Introspect()
        {
            OAuthRevokeRequest? req = await ReadGenericRequestAsync<OAuthRevokeRequest>();
            if (req == null || string.IsNullOrWhiteSpace(req.Token))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Missing required parameter 'token'."
                });
            }

            (string? headerClientId, string? headerClientSecret) = ParseBasicAuthHeader();
            string? clientId = !string.IsNullOrWhiteSpace(headerClientId) ? headerClientId : req.ClientId;
            string? clientSecret = !string.IsNullOrWhiteSpace(headerClientSecret) ? headerClientSecret : req.ClientSecret;

            var clientCheck = await _oauthService.ValidateClientAsync(clientId, clientSecret, null, requireSecretForConfidential: true);
            if (!clientCheck.Succeeded)
            {
                return OAuthErrorResult(clientCheck.StatusCode, clientCheck.Error!);
            }

            string token = req.Token.Trim();
            if (token.Contains('.'))
            {
                var principal = _oauthService.ValidateJwtPrincipal(token);
                if (principal == null)
                {
                    return Ok(new { active = false });
                }

                string? jti = UserAccess.GetTokenJti(principal);
                if (!string.IsNullOrWhiteSpace(jti) && await _oauthService.IsAccessTokenRevokedAsync(jti))
                {
                    return Ok(new { active = false });
                }

                return Ok(new
                {
                    active = true,
                    token_type = "Bearer",
                    sub = UserAccess.GetUserId(principal)?.ToString(),
                    username = UserAccess.GetUsername(principal),
                    role = UserAccess.GetRole(principal),
                    scope = principal.FindFirstValue("scope"),
                    client_id = principal.FindFirstValue("client_id"),
                    jti,
                    exp = principal.FindFirstValue(JwtRegisteredClaimNames.Exp) ?? principal.FindFirstValue("exp")
                });
            }

            string hash = OAuthTokenService.ComputeSha256Hex(token);
            var rt = await _db.RefreshTokens.Include(t => t.User).FirstOrDefaultAsync(t => t.TokenHash == hash);
            if (rt == null || !rt.IsActive || rt.User == null)
            {
                return Ok(new { active = false });
            }

            return Ok(new
            {
                active = true,
                token_type = "refresh_token",
                sub = rt.UserId.ToString(),
                username = rt.User.Username,
                role = rt.User.RoleName,
                scope = rt.Scope,
                client_id = rt.ClientId,
                exp = new DateTimeOffset(rt.ExpiresAtUtc).ToUnixTimeSeconds()
            });
        }

        // --- REST & Mobile JSON Auth Endpoints ---

        [HttpPost("/api/auth/register")]
        public async Task<IActionResult> ApiRegister([FromBody] ApiRegisterRequest? dto)
        {
            if (dto == null || string.IsNullOrWhiteSpace(dto.Username) || string.IsNullOrWhiteSpace(dto.Email) || string.IsNullOrWhiteSpace(dto.Password))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Username, email, and password are required."
                });
            }

            string username = dto.Username.Trim();
            string email = dto.Email.Trim();

            if (username.Length < 3 || username.Length > 32)
            {
                return UnprocessableEntity(new { status = 422, error = "Unprocessable Entity", message = "Username must be between 3 and 32 characters." });
            }

            if (dto.Password.Length < 6)
            {
                return UnprocessableEntity(new { status = 422, error = "Unprocessable Entity", message = "Password must be at least 6 characters long." });
            }

            if (!string.IsNullOrEmpty(dto.ConfirmPassword) && dto.Password != dto.ConfirmPassword)
            {
                return UnprocessableEntity(new { status = 422, error = "Unprocessable Entity", message = "Passwords do not match." });
            }

            if (await _db.Users.AnyAsync(u => u.Username == username || u.Email == email))
            {
                return Conflict(new { status = 409, error = "Conflict", message = "A user with that username or email already exists." });
            }

            string language = await _db.Languages.AnyAsync(l => l.Code == dto.Language) ? dto.Language : "English";
            string currency = await _db.Currencies.AnyAsync(c => c.Code == dto.Currency) ? dto.Currency : "EUR";

            var newUser = new User
            {
                Username = username,
                Email = email,
                PasswordHashed = PasswordHasher.HashPassword(dto.Password),
                Type = 0, // Registered users always start as Member
                Language = language,
                Currency = currency
            };

            _db.Users.Add(newUser);
            await _db.SaveChangesAsync();

            _emailService.SendNotification(newUser.Email, "Welcome to Cosplabuilder!", $"Hello {newUser.Username}, your account is ready.");

            string clientId = string.IsNullOrWhiteSpace(dto.ClientId) ? "cosplabuilder-mobile" : dto.ClientId.Trim();
            var tokens = await _oauthService.IssueTokenPairAsync(newUser, clientId, OAuthScopes.DefaultMemberScope, "local");
            _oauthService.SetAuthCookies(Response, tokens);

            return Created("/api/auth/me", tokens);
        }

        [HttpPost("/api/auth/login")]
        public async Task<IActionResult> ApiLogin([FromBody] ApiLoginRequest? dto)
        {
            if (dto == null || string.IsNullOrWhiteSpace(dto.UsernameOrEmail) || string.IsNullOrWhiteSpace(dto.Password))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Both 'usernameOrEmail' and 'password' are required."
                });
            }

            string normalized = dto.UsernameOrEmail.Trim();
            var user = await _db.Users
                .Include(u => u.AvatarImage)
                .FirstOrDefaultAsync(u => u.Username == normalized || u.Email == normalized);

            if (user == null || !PasswordHasher.VerifyPassword(dto.Password, user.PasswordHashed))
            {
                return Unauthorized(new
                {
                    status = 401,
                    error = OAuthErrorCodes.InvalidGrant,
                    error_description = "Invalid username/email or password."
                });
            }

            string clientId = string.IsNullOrWhiteSpace(dto.ClientId) ? "cosplabuilder-mobile" : dto.ClientId.Trim();
            var clientCheck = await _oauthService.ValidateClientAsync(clientId, null, OAuthGrantTypes.Password, requireSecretForConfidential: false);
            if (!clientCheck.Succeeded)
            {
                return OAuthErrorResult(clientCheck.StatusCode, clientCheck.Error!);
            }

            var scopeCheck = _oauthService.ValidateRequestedScope(clientCheck.Data!, dto.Scope, user);
            if (!scopeCheck.Succeeded)
            {
                return OAuthErrorResult(scopeCheck.StatusCode, scopeCheck.Error!);
            }

            var tokens = await _oauthService.IssueTokenPairAsync(user, clientId, scopeCheck.Data, "local");
            _oauthService.SetAuthCookies(Response, tokens);

            return Ok(tokens);
        }

        [HttpPost("/api/auth/refresh")]
        public async Task<IActionResult> ApiRefresh([FromBody] ApiRefreshRequest? dto)
        {
            string? refreshToken = dto?.RefreshToken;
            if (string.IsNullOrWhiteSpace(refreshToken) && Request.Cookies.TryGetValue(OAuthTokenService.RefreshTokenCookieName, out var cookieRt))
            {
                refreshToken = cookieRt;
            }

            if (string.IsNullOrWhiteSpace(refreshToken))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Missing 'refresh_token'."
                });
            }

            string clientId = string.IsNullOrWhiteSpace(dto?.ClientId) ? "cosplabuilder-mobile" : dto!.ClientId!.Trim();
            var result = await _oauthService.RotateRefreshTokenAsync(refreshToken, clientId, dto?.Scope);
            if (!result.Succeeded)
            {
                return OAuthErrorResult(result.StatusCode, result.Error!);
            }

            _oauthService.SetAuthCookies(Response, result.Data!);
            return Ok(result.Data);
        }

        [HttpPost("/api/auth/logout")]
        public async Task<IActionResult> ApiLogout([FromBody] ApiLogoutRequest? dto = null)
        {
            int? userId = UserAccess.GetUserId(User);
            string? jti = UserAccess.GetTokenJti(User);
            DateTime? exp = UserAccess.GetTokenExpirationUtc(User);

            string? refreshToken = dto?.RefreshToken;
            if (string.IsNullOrWhiteSpace(refreshToken) && Request.Cookies.TryGetValue(OAuthTokenService.RefreshTokenCookieName, out var cookieRt))
            {
                refreshToken = cookieRt;
            }

            if (!userId.HasValue && string.IsNullOrWhiteSpace(refreshToken))
            {
                return Unauthorized(new
                {
                    status = 401,
                    error = OAuthErrorCodes.InvalidToken,
                    error_description = "Provide a valid Bearer access token or refresh_token to sign out."
                });
            }

            await _oauthService.RevokeSessionTokensAsync(
                userId,
                jti,
                exp,
                refreshToken,
                dto?.RevokeAll == true,
                "API /api/auth/logout");

            _oauthService.ClearAuthCookies(Response);
            await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);

            return Ok(new
            {
                status = 200,
                loggedOut = true,
                message = "Access token and refresh token have been revoked."
            });
        }

        [HttpPost("/api/auth/external")]
        [HttpPost("/api/auth/external/{provider}")]
        public async Task<IActionResult> ApiExternalLogin(string? provider, [FromBody] ExternalAuthRequest? dto)
        {
            string? effectiveProvider = !string.IsNullOrWhiteSpace(provider) ? provider : dto?.Provider;
            if (dto == null || string.IsNullOrWhiteSpace(effectiveProvider) || string.IsNullOrWhiteSpace(dto.Token))
            {
                return OAuthErrorResult(StatusCodes.Status400BadRequest, new OAuthErrorResponse
                {
                    Error = OAuthErrorCodes.InvalidRequest,
                    ErrorDescription = "Both 'provider' (google, discord) and external 'token' are required."
                });
            }

            string clientId = string.IsNullOrWhiteSpace(dto.ClientId) ? "cosplabuilder-mobile" : dto.ClientId.Trim();
            var result = await _oauthService.AuthenticateExternalProviderAsync(effectiveProvider, dto.Token, clientId, dto.Scope);
            if (!result.Succeeded)
            {
                return OAuthErrorResult(result.StatusCode, result.Error!);
            }

            _oauthService.SetAuthCookies(Response, result.Data!);
            return Ok(result.Data);
        }

        [HttpGet("/api/auth/me")]
        public async Task<IActionResult> ApiMe()
        {
            if (!UserAccess.IsAuthenticated(User))
            {
                return Unauthorized(new
                {
                    status = 401,
                    error = OAuthErrorCodes.InvalidToken,
                    error_description = "Authentication required. Supply an Authorization: Bearer <jwt> header."
                });
            }

            int? userId = UserAccess.GetUserId(User);
            var user = userId.HasValue
                ? await _db.Users.AsNoTracking().Include(u => u.AvatarImage).FirstOrDefaultAsync(u => u.Id == userId.Value)
                : null;

            if (user == null)
            {
                return Unauthorized(new
                {
                    status = 401,
                    error = OAuthErrorCodes.InvalidToken,
                    error_description = "Token subject no longer exists."
                });
            }

            return Ok(new
            {
                id = user.Id,
                username = user.Username,
                email = user.Email,
                role = user.RoleName,
                userType = user.Type,
                language = user.Language,
                currency = user.Currency,
                avatarUrl = ImageNameHasher.ResolveImageUrl(user.AvatarImage?.FilePath),
                token = new
                {
                    jti = UserAccess.GetTokenJti(User),
                    expiresAtUtc = UserAccess.GetTokenExpirationUtc(User),
                    scopes = UserAccess.GetScopes(User),
                    clientId = User.FindFirstValue("client_id"),
                    authProvider = User.FindFirstValue("auth_provider") ?? "local"
                }
            });
        }

        [HttpPut("/api/auth/preferences")]
        public async Task<IActionResult> ApiUpdatePreferences([FromBody] ApiPreferencesDto? dto)
        {
            if (!UserAccess.IsAuthenticated(User))
            {
                return Unauthorized(new
                {
                    status = 401,
                    error = OAuthErrorCodes.InvalidToken,
                    error_description = "Authentication required to update preferences."
                });
            }

            if (dto == null)
            {
                return BadRequest(new { status = 400, error = "Bad Request", message = "Request body is required." });
            }

            int? userId = UserAccess.GetUserId(User);
            var user = userId.HasValue
                ? await _db.Users.Include(u => u.AvatarImage).FirstOrDefaultAsync(u => u.Id == userId.Value)
                : null;

            if (user == null)
            {
                return NotFound(new { status = 404, error = "Not Found", message = "User account not found." });
            }

            if (!string.IsNullOrWhiteSpace(dto.Language))
            {
                if (!await _db.Languages.AnyAsync(l => l.Code == dto.Language.Trim()))
                {
                    return UnprocessableEntity(new { status = 422, error = "Unprocessable Entity", message = $"Unsupported language '{dto.Language}'." });
                }
                user.Language = dto.Language.Trim();
            }

            if (!string.IsNullOrWhiteSpace(dto.Currency))
            {
                if (!await _db.Currencies.AnyAsync(c => c.Code == dto.Currency.Trim()))
                {
                    return UnprocessableEntity(new { status = 422, error = "Unprocessable Entity", message = $"Unsupported currency '{dto.Currency}'." });
                }
                user.Currency = dto.Currency.Trim();
            }

            if (!string.IsNullOrWhiteSpace(dto.NewPassword))
            {
                if (dto.NewPassword.Length < 6)
                {
                    return UnprocessableEntity(new { status = 422, error = "Unprocessable Entity", message = "New password must be at least 6 characters long." });
                }
                user.PasswordHashed = PasswordHasher.HashPassword(dto.NewPassword);
            }

            if (dto.ImageId.HasValue)
            {
                var img = await _db.Images.FirstOrDefaultAsync(i => i.Id == dto.ImageId.Value);
                if (img == null)
                {
                    return NotFound(new { status = 404, error = "Not Found", message = $"Image #{dto.ImageId.Value} was not found." });
                }
                user.ImageId = img.Id;
                user.AvatarImage = img;
            }

            await _db.SaveChangesAsync();

            string clientId = User.FindFirstValue("client_id") ?? "cosplabuilder-web";
            string scope = user.Type >= 1 ? OAuthScopes.DefaultAdminScope : OAuthScopes.DefaultMemberScope;
            string authProvider = User.FindFirstValue("auth_provider") ?? "local";
            var refreshedTokens = await _oauthService.IssueTokenPairAsync(user, clientId, scope, authProvider);
            _oauthService.SetAuthCookies(Response, refreshedTokens);

            return Ok(refreshedTokens);
        }

        [HttpGet("/api/admin/users")]
        public async Task<IActionResult> ApiAdminGetUsers()
        {
            if (!UserAccess.IsAuthenticated(User))
            {
                return Unauthorized(new { status = 401, error = OAuthErrorCodes.InvalidToken, error_description = "Authentication required." });
            }

            if (!UserAccess.IsAdmin(User))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new
                {
                    status = 403,
                    error = "Forbidden",
                    message = "Administrator privileges are required to list users."
                });
            }

            var users = await _db.Users
                .AsNoTracking()
                .Include(u => u.AvatarImage)
                .OrderBy(u => u.Id)
                .ToListAsync();

            return Ok(users.Select(u => new
            {
                id = u.Id,
                username = u.Username,
                email = u.Email,
                role = u.RoleName,
                type = u.Type,
                language = u.Language,
                currency = u.Currency,
                avatarUrl = ImageNameHasher.ResolveImageUrl(u.AvatarImage?.FilePath)
            }));
        }

        [HttpPost("/api/admin/users/{targetUserId:int}/promote")]
        public async Task<IActionResult> ApiAdminPromoteUser(int targetUserId)
        {
            if (!UserAccess.IsAuthenticated(User))
            {
                return Unauthorized(new { status = 401, error = OAuthErrorCodes.InvalidToken, error_description = "Authentication required." });
            }

            if (!UserAccess.IsAdmin(User))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new
                {
                    status = 403,
                    error = "Forbidden",
                    message = "Administrator privileges are required to promote users."
                });
            }

            if (targetUserId <= 0)
            {
                return BadRequest(new { status = 400, error = "Bad Request", message = "Invalid targetUserId." });
            }

            var targetUser = await _db.Users.Include(u => u.AvatarImage).FirstOrDefaultAsync(u => u.Id == targetUserId);
            if (targetUser == null)
            {
                return NotFound(new { status = 404, error = "Not Found", message = $"User #{targetUserId} was not found." });
            }

            if (targetUser.Type >= 1)
            {
                return Conflict(new { status = 409, error = "Conflict", message = $"User '{targetUser.Username}' is already an Administrator." });
            }

            targetUser.Type = 1;
            await _db.SaveChangesAsync();

            return Ok(new
            {
                status = 200,
                message = $"Promoted '{targetUser.Username}' to Administrator.",
                user = OAuthTokenService.ToUserSummary(targetUser)
            });
        }

        private async Task<OAuthTokenRequest?> ReadTokenRequestAsync()
        {
            if (Request.HasFormContentType)
            {
                var form = await Request.ReadFormAsync();
                return new OAuthTokenRequest
                {
                    GrantType = form["grant_type"].FirstOrDefault(),
                    ClientId = form["client_id"].FirstOrDefault(),
                    ClientSecret = form["client_secret"].FirstOrDefault(),
                    Code = form["code"].FirstOrDefault(),
                    RedirectUri = form["redirect_uri"].FirstOrDefault(),
                    CodeVerifier = form["code_verifier"].FirstOrDefault(),
                    RefreshToken = form["refresh_token"].FirstOrDefault(),
                    Username = form["username"].FirstOrDefault(),
                    Password = form["password"].FirstOrDefault(),
                    Scope = form["scope"].FirstOrDefault(),
                    Provider = form["provider"].FirstOrDefault(),
                    ExternalToken = form["external_token"].FirstOrDefault()
                };
            }

            return await ReadJsonBodyAsync<OAuthTokenRequest>();
        }

        private async Task<T?> ReadGenericRequestAsync<T>() where T : class, new()
        {
            if (Request.HasFormContentType)
            {
                var form = await Request.ReadFormAsync();
                var dict = form.ToDictionary(k => k.Key, v => v.Value.FirstOrDefault());
                string json = JsonSerializer.Serialize(dict);
                return JsonSerializer.Deserialize<T>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            }

            return await ReadJsonBodyAsync<T>();
        }

        private async Task<T?> ReadJsonBodyAsync<T>() where T : class
        {
            try
            {
                if (Request.ContentLength == 0)
                    return null;

                return await JsonSerializer.DeserializeAsync<T>(
                    Request.Body,
                    new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            }
            catch
            {
                return null;
            }
        }

        private (string? ClientId, string? ClientSecret) ParseBasicAuthHeader()
        {
            string? authHeader = Request.Headers.Authorization.FirstOrDefault();
            if (string.IsNullOrWhiteSpace(authHeader) || !authHeader.StartsWith("Basic ", StringComparison.OrdinalIgnoreCase))
            {
                return (null, null);
            }

            try
            {
                string encoded = authHeader["Basic ".Length..].Trim();
                string decoded = Encoding.UTF8.GetString(Convert.FromBase64String(encoded));
                int idx = decoded.IndexOf(':');
                if (idx <= 0)
                    return (null, null);

                return (Uri.UnescapeDataString(decoded[..idx]), Uri.UnescapeDataString(decoded[(idx + 1)..]));
            }
            catch
            {
                return (null, null);
            }
        }

        private IActionResult OAuthErrorResult(int statusCode, OAuthErrorResponse error)
        {
            if (statusCode == StatusCodes.Status401Unauthorized)
            {
                Response.Headers.WWWAuthenticate = "Basic realm=\"Cosplabuilder OAuth2\", error=\"invalid_client\"";
            }

            return StatusCode(statusCode, error);
        }

        private IActionResult RedirectWithOAuthError(string redirectUri, string error, string? description, string? state)
        {
            var query = new Dictionary<string, string?>
            {
                ["error"] = error
            };

            if (!string.IsNullOrWhiteSpace(description))
                query["error_description"] = description;

            if (!string.IsNullOrWhiteSpace(state))
                query["state"] = state;

            return Redirect(QueryHelpers.AddQueryString(redirectUri, query));
        }
    }
}
