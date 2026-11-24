using Cosplabuilder.Helpers;
using Cosplabuilder.Services;
using Cosplabuilder.Views.Data;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.IdentityModel.Tokens;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);

// 1. Configure MySQL Database Context (utf8mb4_lithuanian_ci)
string connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? "Server=localhost;Port=3306;Database=cosplabuilder;Uid=root;Pwd=;CharSet=utf8mb4;";

builder.Services.AddDbContext<AppDBContext>(options =>
{
    var serverVersion = new MySqlServerVersion(new Version(8, 0, 30));
    options.UseMySql(connectionString, serverVersion);
});

// 2. Register Application Services & HTTP Client for External Identity Providers
builder.Services.AddHttpClient();
builder.Services.AddScoped<EmailService>();
builder.Services.AddScoped<OAuthTokenService>();

// 3. Configure OAuth 2.0 JWT Bearer Authentication (Header + HttpOnly Secure Cookie) & 3-Role Authorization (Guest, Member, Admin)
string jwtSecret = builder.Configuration["JwtSettings:SecretKey"]
    ?? "Cosplabuilder-Fallback-SigningKey-Change-In-Production-2026!!";
string jwtIssuer = builder.Configuration["JwtSettings:Issuer"] ?? "Cosplabuilder.AuthServer";
string jwtAudience = builder.Configuration["JwtSettings:Audience"] ?? "Cosplabuilder.Api";

builder.Services.AddAuthentication(options =>
{
    options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultScheme = JwtBearerDefaults.AuthenticationScheme;
})
.AddJwtBearer(options =>
{
    options.MapInboundClaims = false;
    options.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuerSigningKey = true,
        IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtSecret)),
        ValidateIssuer = true,
        ValidIssuer = jwtIssuer,
        ValidateAudience = true,
        ValidAudience = jwtAudience,
        ValidateLifetime = true,
        ClockSkew = TimeSpan.FromSeconds(30),
        NameClaimType = "name",
        RoleClaimType = "role"
    };

    options.Events = new JwtBearerEvents
    {
        OnMessageReceived = context =>
        {
            // Priority 1: Authorization: Bearer <jwt> header (Mobile apps, Postman, REST API clients)
            string? authHeader = context.Request.Headers.Authorization.FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(authHeader) &&
                authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                context.Token = authHeader["Bearer ".Length..].Trim();
                return Task.CompletedTask;
            }

            // Priority 2: HttpOnly + Secure cookie for browser MVC sessions
            if (context.Request.Cookies.TryGetValue(OAuthTokenService.AccessTokenCookieName, out string? cookieToken) &&
                !string.IsNullOrWhiteSpace(cookieToken))
            {
                context.Token = cookieToken;
            }

            return Task.CompletedTask;
        },
        OnTokenValidated = async context =>
        {
            var oauthService = context.HttpContext.RequestServices.GetRequiredService<OAuthTokenService>();
            var db = context.HttpContext.RequestServices.GetRequiredService<AppDBContext>();

            string? jti = context.Principal?.FindFirstValue(JwtRegisteredClaimNames.Jti)
                ?? context.Principal?.FindFirstValue("jti");

            if (string.IsNullOrWhiteSpace(jti) || await oauthService.IsAccessTokenRevokedAsync(jti))
            {
                context.Fail("Access token has been revoked.");
                return;
            }

            string? sub = context.Principal?.FindFirstValue(JwtRegisteredClaimNames.Sub)
                ?? context.Principal?.FindFirstValue("sub");

            if (!string.IsNullOrWhiteSpace(sub) && !sub.StartsWith("client:", StringComparison.Ordinal))
            {
                if (!int.TryParse(sub, out int userId))
                {
                    context.Fail("Invalid subject claim.");
                    return;
                }

                var dbUser = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId);
                if (dbUser == null)
                {
                    context.Fail("User account no longer exists.");
                    return;
                }

                // Ensure the effective role matches current DB state to prevent stale privilege retention
                string currentRole = dbUser.Type >= 1 ? UserRoles.Admin : UserRoles.Member;
                string? tokenRole = context.Principal?.FindFirstValue("role");
                if (!string.Equals(currentRole, tokenRole, StringComparison.Ordinal))
                {
                    if (context.Principal?.Identity is ClaimsIdentity identity)
                    {
                        var oldRole = identity.FindFirst("role");
                        if (oldRole != null) identity.RemoveClaim(oldRole);
                        identity.AddClaim(new Claim("role", currentRole));
                    }
                }
            }
        },
        OnChallenge = async context =>
        {
            if (context.Request.Path.StartsWithSegments("/api") || context.Request.Path.StartsWithSegments("/oauth"))
            {
                context.HandleResponse();
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                context.Response.ContentType = "application/json; charset=utf-8";
                context.Response.Headers.WWWAuthenticate = "Bearer realm=\"Cosplabuilder\", error=\"invalid_token\"";
                await context.Response.WriteAsJsonAsync(new
                {
                    status = 401,
                    error = "invalid_token",
                    error_description = "The access token is missing, expired, invalid, or revoked."
                });
            }
        }
    };
})
.AddCookie(CookieAuthenticationDefaults.AuthenticationScheme, options =>
{
    options.LoginPath = "/login";
    options.LogoutPath = "/logout";
    options.AccessDeniedPath = "/Home/Error?code=403";
    options.Cookie.Name = "Cosplabuilder.Auth";
    options.Cookie.HttpOnly = true;
    options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
    options.Cookie.SameSite = SameSiteMode.Lax;
    options.ExpireTimeSpan = TimeSpan.FromDays(7);
});

builder.Services.AddAuthorization();

builder.Services.AddControllersWithViews()
    .AddJsonOptions(opts =>
    {
        opts.JsonSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    });

var app = builder.Build();

// 4. Ensure initial lookup data, OAuth 2.0 schema/clients, & hypermedia directories exist
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<AppDBContext>();
    await EmailService.EnsureSeedDataAsync(db, app.Environment);
    await OAuthTokenService.EnsureOAuthSchemaAndSeedAsync(db, builder.Configuration);
}

// 5. Global Exception & Status Code Shield Middleware (Strictly prevents HTTP 500)
app.Use(async (context, next) =>
{
    try
    {
        await next();

        if (context.Response.StatusCode >= 500)
        {
            context.Response.StatusCode = StatusCodes.Status400BadRequest;
        }

        if (!context.Response.HasStarted && context.Request.Path.StartsWithSegments("/api"))
        {
            if (context.Response.StatusCode == StatusCodes.Status404NotFound)
            {
                context.Response.ContentType = "application/json; charset=utf-8";
                await context.Response.WriteAsJsonAsync(new
                {
                    status = 404,
                    error = "Not Found",
                    message = $"Endpoint or resource '{context.Request.Path}' was not found."
                });
            }
            else if (context.Response.StatusCode == StatusCodes.Status405MethodNotAllowed)
            {
                context.Response.ContentType = "application/json; charset=utf-8";
                await context.Response.WriteAsJsonAsync(new
                {
                    status = 405,
                    error = "Method Not Allowed",
                    message = $"HTTP method '{context.Request.Method}' is not supported for '{context.Request.Path}'."
                });
            }
        }
    }
    catch (Exception ex)
    {
        if (context.Response.HasStarted)
        {
            return;
        }

        int mappedStatus = ex switch
        {
            OperationCanceledException or TimeoutException => StatusCodes.Status408RequestTimeout,
            DbUpdateException => StatusCodes.Status409Conflict,
            JsonException or FormatException or ArgumentException => StatusCodes.Status400BadRequest,
            UnauthorizedAccessException => StatusCodes.Status403Forbidden,
            _ => StatusCodes.Status422UnprocessableEntity
        };

        context.Response.StatusCode = mappedStatus;

        if (context.Request.Path.StartsWithSegments("/api") || context.Request.Path.StartsWithSegments("/oauth"))
        {
            context.Response.ContentType = "application/json; charset=utf-8";
            await context.Response.WriteAsJsonAsync(new
            {
                status = mappedStatus,
                error = mappedStatus switch
                {
                    400 => "invalid_request",
                    403 => "access_denied",
                    408 => "Request Timeout",
                    409 => "Conflict",
                    _ => "Unprocessable Entity"
                },
                message = ex.Message
            });
        }
        else
        {
            context.Response.Redirect($"/Home/Error?code={mappedStatus}");
        }
    }
});

app.UseHttpsRedirection();
app.UseStaticFiles();

// Explicitly serve uploaded images from both wwwroot/uploads and Media/
string uploadsPath = EmailService.GetUploadsFolderPath(app.Environment);
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new PhysicalFileProvider(uploadsPath),
    RequestPath = "/uploads"
});

string mediaPath = EmailService.GetMediaFolderPath(app.Environment);
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new PhysicalFileProvider(mediaPath),
    RequestPath = "/Media"
});

app.UseRouting();

app.UseAuthentication();

// 6. Silent Refresh Middleware for Browser Sessions (renews expired 15-min Access JWT using 7-day Refresh Token cookie)
app.Use(async (context, next) =>
{
    bool hasBearerHeader = context.Request.Headers.Authorization.Any(h =>
        !string.IsNullOrWhiteSpace(h) && h.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase));

    if (!hasBearerHeader &&
        context.User.Identity?.IsAuthenticated != true &&
        !context.Request.Path.StartsWithSegments("/api") &&
        !context.Request.Path.StartsWithSegments("/oauth") &&
        context.Request.Cookies.TryGetValue(OAuthTokenService.RefreshTokenCookieName, out string? refreshCookie) &&
        !string.IsNullOrWhiteSpace(refreshCookie))
    {
        var oauthService = context.RequestServices.GetRequiredService<OAuthTokenService>();
        var refreshResult = await oauthService.RotateRefreshTokenAsync(refreshCookie, "cosplabuilder-web");
        if (refreshResult.Succeeded && refreshResult.Data != null)
        {
            oauthService.SetAuthCookies(context.Response, refreshResult.Data);
            var refreshedPrincipal = oauthService.ValidateJwtPrincipal(refreshResult.Data.AccessToken);
            if (refreshedPrincipal != null)
            {
                context.User = refreshedPrincipal;
            }
        }
        else
        {
            oauthService.ClearAuthCookies(context.Response);
        }
    }

    await next();
});

app.UseAuthorization();

app.MapStaticAssets();

app.MapControllerRoute(
    name: "default",
    pattern: "{controller=Home}/{action=Index}/{id?}")
    .WithStaticAssets();

app.Run();
