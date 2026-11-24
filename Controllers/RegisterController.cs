using Cosplabuilder.Helpers;
using Cosplabuilder.Models;
using Cosplabuilder.Services;
using Cosplabuilder.Views.Data;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Cosplabuilder.Controllers
{
    public class RegisterController : Controller
    {
        private readonly AppDBContext _db;
        private readonly EmailService _emailService;
        private readonly OAuthTokenService _oauthService;

        public RegisterController(
            AppDBContext db,
            EmailService emailService,
            OAuthTokenService oauthService)
        {
            _db = db;
            _emailService = emailService;
            _oauthService = oauthService;
        }

        [HttpGet("/register")]
        [HttpGet("/Register/Index")]
        public async Task<IActionResult> Index()
        {
            await LoadLookupsAsync();
            return View();
        }

        [HttpPost("/register")]
        [HttpPost("/Register/Index")]
        public async Task<IActionResult> Register(
            string username,
            string email,
            string password,
            string confirmPassword,
            string language = "English",
            string currency = "EUR",
            IFormFile? avatarFile = null)
        {
            await LoadLookupsAsync();

            if (string.IsNullOrWhiteSpace(username) || string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password))
            {
                HttpContext.Response.StatusCode = StatusCodes.Status400BadRequest;
                ViewData["Error"] = "Username, email, and password are required.";
                return View("Index");
            }

            username = username.Trim();
            email = email.Trim();

            if (username.Length < 3 || username.Length > 32)
            {
                HttpContext.Response.StatusCode = StatusCodes.Status422UnprocessableEntity;
                ViewData["Error"] = "Username must be between 3 and 32 characters.";
                return View("Index");
            }

            if (password.Length < 6)
            {
                HttpContext.Response.StatusCode = StatusCodes.Status422UnprocessableEntity;
                ViewData["Error"] = "Password must be at least 6 characters long.";
                return View("Index");
            }

            if (password != confirmPassword)
            {
                HttpContext.Response.StatusCode = StatusCodes.Status422UnprocessableEntity;
                ViewData["Error"] = "Passwords do not match.";
                return View("Index");
            }

            if (avatarFile != null && avatarFile.Length > 0 && !ImageNameHasher.IsAllowedExtension(avatarFile.FileName))
            {
                HttpContext.Response.StatusCode = StatusCodes.Status422UnprocessableEntity;
                ViewData["Error"] = "Unsupported image file extension.";
                return View("Index");
            }

            bool exists = await _db.Users.AnyAsync(u => u.Username == username || u.Email == email);
            if (exists)
            {
                HttpContext.Response.StatusCode = StatusCodes.Status409Conflict;
                ViewData["Error"] = "A user with that username or email already exists.";
                return View("Index");
            }

            bool validLang = await _db.Languages.AnyAsync(l => l.Code == language);
            if (!validLang) language = "English";

            bool validCurr = await _db.Currencies.AnyAsync(c => c.Code == currency);
            if (!validCurr) currency = "EUR";

            var newUser = new User
            {
                Username = username,
                Email = email,
                PasswordHashed = PasswordHasher.HashPassword(password),
                Type = 0,
                Language = language,
                Currency = currency
            };

            _db.Users.Add(newUser);
            await _db.SaveChangesAsync();

            if (avatarFile != null && avatarFile.Length > 0)
            {
                Image img = await _emailService.SaveUploadedImageAsync(
                    _db,
                    avatarFile,
                    $"{username} avatar",
                    newUser.Id);

                newUser.ImageId = img.Id;
                newUser.AvatarImage = img;
                await _db.SaveChangesAsync();
            }

            _emailService.SendNotification(newUser.Email, "Welcome to Cosplabuilder!", $"Hello {newUser.Username}, your account is ready.");

            var tokens = await _oauthService.IssueTokenPairAsync(newUser, "cosplabuilder-web", OAuthScopes.DefaultMemberScope, "local");
            _oauthService.SetAuthCookies(Response, tokens);

            TempData["FlashSuccess"] = $"Welcome, {newUser.Username}! Your account has been created.";
            return RedirectToAction("Index", "Profile");
        }

        private async System.Threading.Tasks.Task LoadLookupsAsync()
        {
            ViewBag.Languages = await _db.Languages.OrderBy(l => l.Code).Select(l => l.Code).ToListAsync();
            ViewBag.Currencies = await _db.Currencies.OrderBy(c => c.Code).Select(c => c.Code).ToListAsync();
        }
    }
}
