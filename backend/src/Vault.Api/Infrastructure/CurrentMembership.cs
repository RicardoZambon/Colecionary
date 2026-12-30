using System.Security.Claims;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Vault.Application.Abstractions;

namespace Vault.Api.Infrastructure;

/// <summary>
/// Makes a request act with the role its user has now, not the one the token
/// was issued with.
/// </summary>
/// <remarks>
/// A token lives for hours. Without this, a change in the members list only
/// took effect at the next sign-in. The role is replaced rather than the token
/// refused, so a changed role does not sign anybody out in the middle of their
/// work; only a user who is no longer in the account gets a 401.
/// </remarks>
public static class CurrentMembership
{
    public static async Task ApplyAsync(TokenValidatedContext context)
    {
        if (context.Principal?.Identity is not ClaimsIdentity identity
            || !Guid.TryParse(identity.FindFirst(VaultClaims.Subject)?.Value, out var userId)
            || !Guid.TryParse(identity.FindFirst(VaultClaims.TenantId)?.Value, out var tenantId))
        {
            context.Fail("The token names no user.");
            return;
        }

        var users = context.HttpContext.RequestServices.GetRequiredService<IUserRepository>();
        var role = await users.FindCurrentRoleAsync(userId, tenantId, context.HttpContext.RequestAborted);
        if (role is null)
        {
            context.Fail("The user is no longer in the account.");
            return;
        }

        foreach (var issued in identity.FindAll(ClaimTypes.Role).ToList())
        {
            identity.RemoveClaim(issued);
        }

        identity.AddClaim(new Claim(ClaimTypes.Role, role.Value.ToString()));
    }
}
