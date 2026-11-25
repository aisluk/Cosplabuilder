using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using System.Text.Json.Serialization;

namespace Cosplabuilder.Models
{
    public static class OAuthErrorCodes
    {
        public const string InvalidRequest = "invalid_request"; // 400
        public const string InvalidClient = "invalid_client"; // 401
        public const string InvalidGrant = "invalid_grant"; // 400
        public const string UnauthorizedClient = "unauthorized_client"; // 400
        public const string UnsupportedGrantType = "unsupported_grant_type"; // 400
        public const string InvalidScope = "invalid_scope"; // 400
        public const string UnsupportedResponseType = "unsupported_response_type"; // 400
        public const string AccessDenied = "access_denied"; // 400
        public const string InvalidToken = "invalid_token"; // 400
    }

    public static class OAuthGrantTypes
    {
        public const string AuthorizationCode = "authorization_code";
        public const string RefreshToken = "refresh_token";
        public const string Password = "password";
        public const string ClientCredentials = "client_credentials";
        public const string ExternalToken = "external_token";
    }

    public static class OAuthScopes
    {
        public const string OpenId = "openid";
        public const string Profile = "profile";
        public const string Email = "email";
        public const string ProjectsRead = "projects:read";
        public const string ProjectsWrite = "projects:write";
        public const string WorkshopRead = "workshop:read";
        public const string WorkshopWrite = "workshop:write";
        public const string OfflineAccess = "offline_access";
        public const string Admin = "admin";

        public static readonly HashSet<string> AllSupported = new(StringComparer.Ordinal)
        {
            OpenId,
            Profile,
            Email,
            ProjectsRead,
            ProjectsWrite,
            WorkshopRead,
            WorkshopWrite,
            OfflineAccess,
            Admin
        };

        public const string DefaultMemberScope = "openid profile email projects:read projects:write workshop:read workshop:write offline_access";
        public const string DefaultAdminScope = "openid profile email projects:read projects:write workshop:read workshop:write offline_access admin";
    }

    [Table("OAuthClient")]
    public class OAuthClient
    {
        [Key]
        [Column("id_OAuthClient")]
        public int Id { get; set; }

        [Required]
        [MaxLength(64)]
        [Column("ClientId")]
        public string ClientId { get; set; } = string.Empty;

        [MaxLength(255)]
        [Column("ClientSecretHash")]
        public string? ClientSecretHash { get; set; }

        [Required]
        [MaxLength(128)]
        [Column("Name")]
        public string Name { get; set; } = string.Empty;

        [Column("IsConfidential")]
        public bool IsConfidential { get; set; }

        [Required]
        [MaxLength(255)]
        [Column("AllowedGrantTypes")]
        public string AllowedGrantTypes { get; set; } = string.Empty;

        [Required]
        [MaxLength(512)]
        [Column("AllowedScopes")]
        public string AllowedScopes { get; set; } = string.Empty;

        [MaxLength(1024)]
        [Column("RedirectUris")]
        public string RedirectUris { get; set; } = string.Empty;

        [Column("IsActive")]
        public bool IsActive { get; set; } = true;

        [Column("CreatedAtUtc")]
        public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;
    }

    [Table("OAuthAuthorizationCode")]
    public class OAuthAuthorizationCode
    {
        [Key]
        [Column("id_OAuthAuthorizationCode")]
        public int Id { get; set; }

        [Required]
        [MaxLength(128)]
        [Column("CodeHash")]
        public string CodeHash { get; set; } = string.Empty;

        [Required]
        [MaxLength(64)]
        [Column("ClientId")]
        public string ClientId { get; set; } = string.Empty;

        [Column("fk_Userid_User")]
        public int UserId { get; set; }

        [Required]
        [MaxLength(512)]
        [Column("RedirectUri")]
        public string RedirectUri { get; set; } = string.Empty;

        [Required]
        [MaxLength(512)]
        [Column("Scope")]
        public string Scope { get; set; } = string.Empty;

        [MaxLength(128)]
        [Column("CodeChallenge")]
        public string? CodeChallenge { get; set; }

        [MaxLength(16)]
        [Column("CodeChallengeMethod")]
        public string? CodeChallengeMethod { get; set; }

        [Column("ExpiresAtUtc")]
        public DateTime ExpiresAtUtc { get; set; }

        [Column("ConsumedAtUtc")]
        public DateTime? ConsumedAtUtc { get; set; }

        [ForeignKey(nameof(UserId))]
        public User? User { get; set; }
    }

    [Table("RefreshToken")]
    public class RefreshToken
    {
        [Key]
        [Column("id_RefreshToken")]
        public int Id { get; set; }

        [Required]
        [MaxLength(128)]
        [Column("TokenHash")]
        public string TokenHash { get; set; } = string.Empty;

        [Required]
        [MaxLength(64)]
        [Column("FamilyId")]
        public string FamilyId { get; set; } = string.Empty;

        [Column("fk_Userid_User")]
        public int UserId { get; set; }

        [Required]
        [MaxLength(64)]
        [Column("ClientId")]
        public string ClientId { get; set; } = string.Empty;

        [Required]
        [MaxLength(512)]
        [Column("Scope")]
        public string Scope { get; set; } = string.Empty;

        [MaxLength(64)]
        [Column("AccessTokenJti")]
        public string? AccessTokenJti { get; set; }

        [Required]
        [MaxLength(32)]
        [Column("AuthProvider")]
        public string AuthProvider { get; set; } = "local";

        [Column("CreatedAtUtc")]
        public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;

        [Column("ExpiresAtUtc")]
        public DateTime ExpiresAtUtc { get; set; }

        [Column("RevokedAtUtc")]
        public DateTime? RevokedAtUtc { get; set; }

        [MaxLength(128)]
        [Column("RevokedReason")]
        public string? RevokedReason { get; set; }

        [MaxLength(128)]
        [Column("ReplacedByTokenHash")]
        public string? ReplacedByTokenHash { get; set; }

        [ForeignKey(nameof(UserId))]
        public User? User { get; set; }

        [NotMapped]
        public bool IsExpired => DateTime.UtcNow >= ExpiresAtUtc;

        [NotMapped]
        public bool IsRevoked => RevokedAtUtc.HasValue;

        [NotMapped]
        public bool IsActive => !IsRevoked && !IsExpired;
    }

    [Table("RevokedAccessToken")]
    public class RevokedAccessToken
    {
        [Key]
        [Column("id_RevokedAccessToken")]
        public int Id { get; set; }

        [Required]
        [MaxLength(64)]
        [Column("Jti")]
        public string Jti { get; set; } = string.Empty;

        [Column("fk_Userid_User")]
        public int? UserId { get; set; }

        [Column("RevokedAtUtc")]
        public DateTime RevokedAtUtc { get; set; } = DateTime.UtcNow;

        [Column("ExpiresAtUtc")]
        public DateTime ExpiresAtUtc { get; set; }

        [MaxLength(128)]
        [Column("Reason")]
        public string? Reason { get; set; }
    }

    [Table("ExternalUserLogin")]
    public class ExternalUserLogin
    {
        [Key]
        [Column("id_ExternalUserLogin")]
        public int Id { get; set; }

        [Column("fk_Userid_User")]
        public int UserId { get; set; }

        [Required]
        [MaxLength(32)]
        [Column("Provider")]
        public string Provider { get; set; } = string.Empty;

        [Required]
        [MaxLength(128)]
        [Column("ProviderSubject")]
        public string ProviderSubject { get; set; } = string.Empty;

        [MaxLength(255)]
        [Column("ProviderEmail")]
        public string? ProviderEmail { get; set; }

        [Column("CreatedAtUtc")]
        public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;

        [ForeignKey(nameof(UserId))]
        public User? User { get; set; }
    }

    public class OAuthErrorResponse
    {
        [JsonPropertyName("error")]
        public string Error { get; set; } = string.Empty;

        [JsonPropertyName("error_description")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? ErrorDescription { get; set; }

        [JsonPropertyName("error_uri")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? ErrorUri { get; set; }
    }

    public class OAuthTokenRequest
    {
        [JsonPropertyName("grant_type")]
        public string? GrantType { get; set; }

        [JsonPropertyName("client_id")]
        public string? ClientId { get; set; }

        [JsonPropertyName("client_secret")]
        public string? ClientSecret { get; set; }

        [JsonPropertyName("code")]
        public string? Code { get; set; }

        [JsonPropertyName("redirect_uri")]
        public string? RedirectUri { get; set; }

        [JsonPropertyName("code_verifier")]
        public string? CodeVerifier { get; set; }

        [JsonPropertyName("refresh_token")]
        public string? RefreshToken { get; set; }

        [JsonPropertyName("username")]
        public string? Username { get; set; }

        [JsonPropertyName("password")]
        public string? Password { get; set; }

        [JsonPropertyName("scope")]
        public string? Scope { get; set; }

        [JsonPropertyName("provider")]
        public string? Provider { get; set; }

        [JsonPropertyName("external_token")]
        public string? ExternalToken { get; set; }
    }

    public class OAuthTokenResponse
    {
        [JsonPropertyName("access_token")]
        public string AccessToken { get; set; } = string.Empty;

        [JsonPropertyName("token_type")]
        public string TokenType { get; set; } = "Bearer";

        [JsonPropertyName("expires_in")]
        public int ExpiresIn { get; set; }

        [JsonPropertyName("refresh_token")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? RefreshToken { get; set; }

        [JsonPropertyName("scope")]
        public string Scope { get; set; } = string.Empty;

        [JsonPropertyName("user")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public OAuthUserSummary? User { get; set; }
    }

    public class OAuthUserSummary
    {
        [JsonPropertyName("id")]
        public int Id { get; set; }

        [JsonPropertyName("username")]
        public string Username { get; set; } = string.Empty;

        [JsonPropertyName("email")]
        public string Email { get; set; } = string.Empty;

        [JsonPropertyName("role")]
        public string Role { get; set; } = string.Empty;

        [JsonPropertyName("language")]
        public string Language { get; set; } = "English";

        [JsonPropertyName("currency")]
        public string Currency { get; set; } = "EUR";

        [JsonPropertyName("avatarUrl")]
        public string? AvatarUrl { get; set; }
    }

    public class ApiLoginRequest
    {
        public string UsernameOrEmail { get; set; } = string.Empty;
        public string Password { get; set; } = string.Empty;
        public string? ClientId { get; set; }
        public string? Scope { get; set; }
    }

    public class ApiRegisterRequest
    {
        public string Username { get; set; } = string.Empty;
        public string Email { get; set; } = string.Empty;
        public string Password { get; set; } = string.Empty;
        public string ConfirmPassword { get; set; } = string.Empty;
        public string Language { get; set; } = "English";
        public string Currency { get; set; } = "EUR";
        public string? ClientId { get; set; }
    }

    public class ApiRefreshRequest
    {
        [JsonPropertyName("refresh_token")]
        public string RefreshToken { get; set; } = string.Empty;

        [JsonPropertyName("client_id")]
        public string? ClientId { get; set; }

        [JsonPropertyName("scope")]
        public string? Scope { get; set; }
    }

    public class ApiLogoutRequest
    {
        [JsonPropertyName("refresh_token")]
        public string? RefreshToken { get; set; }

        [JsonPropertyName("revoke_all")]
        public bool RevokeAll { get; set; } = false;
    }

    public class ExternalAuthRequest
    {
        [JsonPropertyName("provider")]
        public string? Provider { get; set; }

        [JsonPropertyName("token")]
        public string Token { get; set; } = string.Empty;

        [JsonPropertyName("client_id")]
        public string? ClientId { get; set; }

        [JsonPropertyName("scope")]
        public string? Scope { get; set; }
    }

    public class OAuthRevokeRequest
    {
        [JsonPropertyName("token")]
        public string? Token { get; set; }

        [JsonPropertyName("token_type_hint")]
        public string? TokenTypeHint { get; set; }

        [JsonPropertyName("client_id")]
        public string? ClientId { get; set; }

        [JsonPropertyName("client_secret")]
        public string? ClientSecret { get; set; }
    }
}
