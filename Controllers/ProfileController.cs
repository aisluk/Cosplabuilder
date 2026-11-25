using Cosplabuilder.Helpers;
using Cosplabuilder.Models;
using Cosplabuilder.Services;
using Cosplabuilder.Views.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.Security.Claims;

namespace Cosplabuilder.Controllers
{
    public class ProfileController : Controller
    {
        private readonly AppDBContext _db;
        private readonly EmailService _emailService;
        private readonly OAuthTokenService _oauthService;

        public ProfileController(AppDBContext db, EmailService emailService, OAuthTokenService oauthService)
        {
            _db = db;
            _emailService = emailService;
            _oauthService = oauthService;
        }

        [HttpGet("/profile")]
        [HttpGet("/dashboard")]
        [HttpGet("/Profile/Index")]
        public IActionResult Index() => View("~/Views/Home/Index.cshtml");

        [HttpPost("/profile/preferences")]
        public async Task<IActionResult> UpdatePreferences(
            string language,
            string currency,
            string? newPassword,
            IFormFile? avatarFile)
        {
            int? userId = UserAccess.GetUserId(User);
            if (!userId.HasValue)
            {
                return RedirectToAction("Index", "Login");
            }

            var user = await _db.Users
                .Include(u => u.AvatarImage)
                .FirstOrDefaultAsync(u => u.Id == userId.Value);
            if (user == null)
            {
                return NotFound();
            }

            if (!string.IsNullOrWhiteSpace(language) && await _db.Languages.AnyAsync(l => l.Code == language))
            {
                user.Language = language;
            }

            if (!string.IsNullOrWhiteSpace(currency) && await _db.Currencies.AnyAsync(c => c.Code == currency))
            {
                user.Currency = currency;
            }

            if (!string.IsNullOrWhiteSpace(newPassword))
            {
                if (newPassword.Length < 6)
                {
                    TempData["FlashError"] = "New password must be at least 6 characters.";
                    return RedirectToAction("Index");
                }
                user.PasswordHashed = PasswordHasher.HashPassword(newPassword);
            }

            string? activeAvatarPath = user.AvatarImage?.FilePath;
            if (avatarFile != null && avatarFile.Length > 0)
            {
                if (!ImageNameHasher.IsAllowedExtension(avatarFile.FileName))
                {
                    TempData["FlashError"] = "Unsupported image file extension.";
                    return RedirectToAction("Index");
                }

                var uploadedImg = await _emailService.SaveUploadedImageAsync(
                    _db,
                    avatarFile,
                    $"{user.Username} avatar",
                    user.Id);

                if (uploadedImg != null)
                {
                    user.ImageId = uploadedImg.Id;
                    user.AvatarImage = uploadedImg;
                    activeAvatarPath = uploadedImg.FilePath;
                }
            }

            await _db.SaveChangesAsync();

            // Refresh JWT + Refresh Token cookies so updated avatar, currency, and language appear immediately
            string scope = user.Type >= 1 ? OAuthScopes.DefaultAdminScope : OAuthScopes.DefaultMemberScope;
            var refreshedTokens = await _oauthService.IssueTokenPairAsync(user, "cosplabuilder-web", scope, "local");
            _oauthService.SetAuthCookies(Response, refreshedTokens);

            TempData["FlashSuccess"] = "Profile preferences updated.";
            return RedirectToAction("Index");
        }

        [HttpPost("/profile/users/{targetUserId:int}/promote")]
        public async Task<IActionResult> PromoteUserToAdmin(int targetUserId)
        {
            if (!UserAccess.IsAdmin(User))
            {
                return RedirectToAction("Error", "Home", new { code = 403, message = "Administrator privileges required." });
            }

            var targetUser = await _db.Users.FirstOrDefaultAsync(u => u.Id == targetUserId);
            if (targetUser == null)
            {
                return RedirectToAction("Error", "Home", new { code = 404, message = "User not found." });
            }

            if (targetUser.Type >= 1)
            {
                TempData["FlashError"] = "Administrators cannot be demoted back to regular members.";
                return RedirectToAction("Index");
            }

            targetUser.Type = 1;
            await _db.SaveChangesAsync();
            TempData["FlashSuccess"] = $"Promoted '{targetUser.Username}' to Administrator.";
            return RedirectToAction("Index");
        }
    }
}
