using Cosplabuilder.Helpers;
using Cosplabuilder.Models;
using Cosplabuilder.Services;
using Cosplabuilder.Views.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Cosplabuilder.Controllers
{
    public class LoginController : Controller
    {
        private readonly AppDBContext _db;
        private readonly OAuthTokenService _oauthService;

        public LoginController(AppDBContext db, OAuthTokenService oauthService)
        {
            _db = db;
            _oauthService = oauthService;
        }

        [HttpGet("/login")]
        [HttpGet("/Login/Index")]
        public IActionResult Index(string? returnUrl = null)
        {
            ViewData["ReturnUrl"] = returnUrl;
            return View("~/Views/Home/Index.cshtml");
        }

        [HttpPost("/login")]
        [HttpPost("/Login/Index")]
        public async Task<IActionResult> Login(string usernameOrEmail, string password, string? returnUrl = null)
        {
            ViewData["ReturnUrl"] = returnUrl;

            if (string.IsNullOrWhiteSpace(usernameOrEmail) || string.IsNullOrWhiteSpace(password))
            {
                HttpContext.Response.StatusCode = StatusCodes.Status400BadRequest;
                ViewData["Error"] = "Please enter both your username/email and password.";
                return View("Index");
            }

            string normalized = usernameOrEmail.Trim();
            var user = await _db.Users
                .Include(u => u.AvatarImage)
                .FirstOrDefaultAsync(u => u.Username == normalized || u.Email == normalized);

            if (user == null || !PasswordHasher.VerifyPassword(password, user.PasswordHashed))
            {
                HttpContext.Response.StatusCode = StatusCodes.Status401Unauthorized;
                ViewData["Error"] = "Invalid username/email or password.";
                return View("Index");
            }

            string scope = user.Type >= 1 ? OAuthScopes.DefaultAdminScope : OAuthScopes.DefaultMemberScope;
            var tokens = await _oauthService.IssueTokenPairAsync(user, "cosplabuilder-web", scope, "local");
            _oauthService.SetAuthCookies(Response, tokens);

            if (!string.IsNullOrWhiteSpace(returnUrl) && Url.IsLocalUrl(returnUrl))
            {
                return Redirect(returnUrl);
            }

            return RedirectToAction("Index", "Profile");
        }

        [HttpPost("/logout")]
        [HttpPost("/Login/Logout")]
        public async Task<IActionResult> Logout()
        {
            int? userId = UserAccess.GetUserId(User);
            string? jti = UserAccess.GetTokenJti(User);
            DateTime? exp = UserAccess.GetTokenExpirationUtc(User);

            if (string.IsNullOrWhiteSpace(jti) && Request.Cookies.TryGetValue(OAuthTokenService.AccessTokenCookieName, out var accessCookie))
            {
                var principal = _oauthService.ValidateJwtPrincipal(accessCookie);
                if (principal != null)
                {
                    userId ??= UserAccess.GetUserId(principal);
                    jti = UserAccess.GetTokenJti(principal);
                    exp = UserAccess.GetTokenExpirationUtc(principal);
                }
            }

            Request.Cookies.TryGetValue(OAuthTokenService.RefreshTokenCookieName, out var refreshCookie);

            await _oauthService.RevokeSessionTokensAsync(
                userId,
                jti,
                exp,
                refreshCookie,
                revokeAllForUser: false,
                reason: "Browser logout");

            _oauthService.ClearAuthCookies(Response);
            await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);

            TempData["FlashSuccess"] = "You have been signed out and your session tokens were revoked.";
            return RedirectToAction("Index", "Home");
        }
    }
}
