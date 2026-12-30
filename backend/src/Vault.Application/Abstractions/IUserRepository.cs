using Vault.Domain.Entities;
using Vault.Domain.Enums;

namespace Vault.Application.Abstractions;

public interface IUserRepository
{
    /// <summary>Tenant-filtered lookup by email.</summary>
    Task<User?> GetByEmailAsync(string email, CancellationToken ct);

    /// <summary>
    /// Cross-tenant lookup for login (no tenant claim exists yet at that
    /// point). Implementations must use IgnoreQueryFilters.
    /// </summary>
    Task<User?> FindForLoginAsync(string email, CancellationToken ct);

    /// <summary>
    /// The role a signed-in user has right now, or null when they are no longer
    /// in that tenant. Runs while the token is being validated, so there is no
    /// current tenant yet: both ids come from the signed token, and
    /// implementations must use IgnoreQueryFilters and match on both.
    /// </summary>
    Task<MemberRole?> FindCurrentRoleAsync(Guid userId, Guid tenantId, CancellationToken ct);

    Task<User?> GetByIdAsync(Guid id, CancellationToken ct);

    Task<List<User>> ListTenantMembersAsync(CancellationToken ct);

    void Add(User user);

    void Remove(User user);

    Task SaveChangesAsync(CancellationToken ct);
}
