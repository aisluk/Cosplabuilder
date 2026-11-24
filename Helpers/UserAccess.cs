using Cosplabuilder.Models;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Cosplabuilder.Helpers
{
    public static class UserRoles
    {
        public const string Guest = "Guest";
        public const string Member = "Member";
        public const string Admin = "Admin";
    }

    public static class UserAccess
    {
        public static bool IsAuthenticated(ClaimsPrincipal? user)
        {
            return user?.Identity?.IsAuthenticated == true;
        }

        public static int? GetUserId(ClaimsPrincipal? user)
        {
            if (!IsAuthenticated(user) || user == null)
                return null;

            string? val = user.FindFirstValue(ClaimTypes.NameIdentifier)
                ?? user.FindFirstValue(JwtRegisteredClaimNames.Sub)
                ?? user.FindFirstValue("sub");

            if (int.TryParse(val, out int id))
                return id;

            return null;
        }

        public static string GetUsername(ClaimsPrincipal? user)
        {
            if (!IsAuthenticated(user) || user == null)
                return UserRoles.Guest;

            return user.FindFirstValue(ClaimTypes.Name)
                ?? user.FindFirstValue(JwtRegisteredClaimNames.UniqueName)
                ?? user.FindFirstValue("name")
                ?? UserRoles.Member;
        }

        public static string GetRole(ClaimsPrincipal? user)
        {
            if (!IsAuthenticated(user) || user == null)
                return UserRoles.Guest;

            return user.FindFirstValue(ClaimTypes.Role)
                ?? user.FindFirstValue("role")
                ?? UserRoles.Member;
        }

        public static string? GetTokenJti(ClaimsPrincipal? user)
        {
            if (!IsAuthenticated(user) || user == null)
                return null;

            return user.FindFirstValue(JwtRegisteredClaimNames.Jti)
                ?? user.FindFirstValue("jti");
        }

        public static DateTime? GetTokenExpirationUtc(ClaimsPrincipal? user)
        {
            if (!IsAuthenticated(user) || user == null)
                return null;

            string? expVal = user.FindFirstValue(JwtRegisteredClaimNames.Exp)
                ?? user.FindFirstValue("exp");

            if (long.TryParse(expVal, out long unixSeconds))
            {
                return DateTimeOffset.FromUnixTimeSeconds(unixSeconds).UtcDateTime;
            }

            return null;
        }

        public static IReadOnlyList<string> GetScopes(ClaimsPrincipal? user)
        {
            if (!IsAuthenticated(user) || user == null)
                return Array.Empty<string>();

            string? scopeStr = user.FindFirstValue("scope");
            if (string.IsNullOrWhiteSpace(scopeStr))
                return Array.Empty<string>();

            return scopeStr.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        }

        public static bool HasScope(ClaimsPrincipal? user, string requiredScope)
        {
            if (!IsAuthenticated(user))
                return false;

            var scopes = GetScopes(user);
            // Cookie sessions or legacy principals without explicit scope claim inherit role-based access
            if (scopes.Count == 0)
                return true;

            return scopes.Contains(requiredScope, StringComparer.Ordinal);
        }

        public static bool IsAdmin(ClaimsPrincipal? user)
        {
            return IsAuthenticated(user) &&
                   string.Equals(GetRole(user), UserRoles.Admin, StringComparison.OrdinalIgnoreCase);
        }

        public static bool CanManageResource(ClaimsPrincipal? user, int resourceOwnerUserId)
        {
            if (!IsAuthenticated(user))
                return false;

            if (IsAdmin(user))
                return true;

            int? currentUserId = GetUserId(user);
            return currentUserId.HasValue && currentUserId.Value == resourceOwnerUserId;
        }

        public static bool CanViewProject(ClaimsPrincipal? user, Project project)
        {
            if (project.IsPublic)
                return true;

            return CanManageResource(user, project.UserId);
        }

        // computes entity tags to check if data has changed, and saves connection resources if nothing updated
        public static string ComputeETag(object payload)
        {
            string json = JsonSerializer.Serialize(payload);
            byte[] hash = SHA256.HashData(Encoding.UTF8.GetBytes(json));
            string hex = Convert.ToHexString(hash, 0, 12).ToLowerInvariant();
            return $"\"{hex}\"";
        }
    }
}
