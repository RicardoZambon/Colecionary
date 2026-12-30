using System.Net;
using System.Net.Http.Json;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Vault.Application.Collections.Dtos;
using Vault.Application.Store;
using Vault.Infrastructure.Persistence;

namespace Vault.IntegrationTests;

/// <summary>
/// Reads rows shaped the way the code wrote them <em>before</em> per-copy fields
/// existed — which is what every already-running vault actually contains.
/// </summary>
/// <remarks>
/// <para>
/// This is the test whose absence shipped a 500. Every other suite writes its
/// rows with the current code, so every <c>Copies</c> document they read already
/// carries a <c>Custom</c> key; nothing exercised a document without one. A
/// nested owned JSON collection does <b>not</b> materialise as an empty list
/// when its key is missing — EF assigns the navigation null, and mapping the
/// item threw, taking the whole collection graph with it.
/// </para>
/// <para>
/// Two things are pinned here, and the pair is the point. The <b>read</b>
/// survives the legacy shape, because a migration is a one-time repair and
/// cannot stop an older build from writing that shape again afterwards — which
/// is how the 500 came back on a database whose backfill had already run.
/// And the <b>backfill still repairs storage</b>, asserted against the raw
/// document rather than the response, so tolerance on the read can never be
/// mistaken for the migration having become optional.
/// </para>
/// <para>
/// It drives the real migrations rather than a copy of their SQL: migrating one
/// step down is precisely what produces the legacy shape, so the assertions
/// below are about the statements that actually ship.
/// </para>
/// </remarks>
[Collection(nameof(ApiCollection))]
public class LegacyRowCompatibilityTests(VaultApiFactory factory)
{
    private const string BeforeTheBackfill = "20260903205747_AddFieldScopesAndCollectionFields";
    private const string AfterTheBackfill = "20260904214258_BackfillCopyCustomJson";

    /// <summary>
    /// Every item's <c>Copies</c> document, verbatim.
    /// </summary>
    /// <remarks>
    /// Migrating down rewrites <em>every</em> row, not only this test's, so it
    /// would strip the per-copy values the seeded demo vault carries and that
    /// <c>ContractTests</c> reads. Snapshotting the raw JSON and putting it back
    /// leaves the database byte-identical, and does it without this test knowing
    /// anything about what the seeder writes.
    /// </remarks>
    private async Task<List<(string Collection, string Item, string Copies)>> SnapshotCopies()
    {
        var rows = new List<(string, string, string)>();
        await using var connection = new SqlConnection(factory.ConnectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT CollectionId, Id, Copies FROM Catalog.Items;";
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            rows.Add((reader.GetString(0), reader.GetString(1), reader.GetString(2)));
        }

        return rows;
    }

    private async Task RestoreCopies(List<(string Collection, string Item, string Copies)> rows)
    {
        await using var connection = new SqlConnection(factory.ConnectionString);
        await connection.OpenAsync();
        foreach (var row in rows)
        {
            await using var command = connection.CreateCommand();
            command.CommandText =
                "UPDATE Catalog.Items SET Copies = @j WHERE CollectionId = @c AND Id = @i;";
            command.Parameters.AddWithValue("@j", row.Copies);
            command.Parameters.AddWithValue("@c", row.Collection);
            command.Parameters.AddWithValue("@i", row.Item);
            await command.ExecuteNonQueryAsync();
        }
    }

    /// <summary>One item's <c>Copies</c> document, verbatim, to assert on shape.</summary>
    private async Task<string> StoredCopies(string collectionId, string itemId) =>
        (await SnapshotCopies())
            .Single(row => row.Collection == collectionId && row.Item == itemId)
            .Copies;

    /// <summary>Null goes to the newest migration.</summary>
    private async Task MigrateTo(string? target)
    {
        using var scope = factory.Services.CreateScope();
        // IMigrator is one of EF's internal services, so it comes from the
        // context's own provider rather than the application's.
        var db = scope.ServiceProvider.GetRequiredService<VaultDbContext>();
        await db.GetService<IMigrator>().MigrateAsync(target);
    }

    [Fact]
    public async Task AVaultStoredBeforePerCopyFields_StillReads()
    {
        var client = await factory.CreateAuthenticatedClientAsync("marcus@example.com");

        var created = (await (await client.PostAsJsonAsync(
            "/api/collections",
            new CreateCollectionRequest("Legacy", "Rows from before")))
            .Content.ReadFromJsonAsync<CollectionDto>())!;

        var seeded = created with
        {
            Items =
            [
                new ItemDto("i1", "One Piece Vol. 1", "", 1997, 45, "", [], "",
                    [new CustomFieldValueDto("Volumes", "1")],
                    Copies:
                    [
                        new ItemCopyDto("i1_c1", "Good", 12),
                        new ItemCopyDto("i1_c2", "Mint", 30),
                    ]),
            ],
        };
        (await client.PutCollectionAsync(seeded)).EnsureSuccessStatusCode();

        var before = await SnapshotCopies();

        try
        {
            // Down() strips the key from every stored copy, which *is* the shape
            // a vault running yesterday's build has on disk.
            await MigrateTo(BeforeTheBackfill);

            // The shape really is the legacy one — asserted against the stored
            // document, so the rest of this test cannot pass vacuously if a
            // future Down() stops stripping the key.
            Assert.DoesNotContain("\"Custom\"", await StoredCopies(created.Id, "i1"));

            // And the read survives it. One copy in this shape used to answer
            // 500 for every collection the account had, which is a blast radius
            // out of all proportion to a missing empty array — and the migration
            // cannot prevent a recurrence, because an older build writes the old
            // shape again the moment it is deployed over the new schema.
            var beforeBackfill = await client.GetAsync("/api/collections");
            Assert.Equal(HttpStatusCode.OK, beforeBackfill.StatusCode);
            Assert.All(
                (await beforeBackfill.Content.ReadFromJsonAsync<List<VersionedCollectionDto>>())!
                    .Single(c => c.Collection.Id == created.Id).Collection.Items
                    .SelectMany(i => i.Copies),
                copy => Assert.Empty(copy.Custom));

            await MigrateTo(AfterTheBackfill);

            // Storage is repaired, not merely tolerated. This is what keeps the
            // migration from looking optional now that the read no longer fails.
            Assert.Contains("\"Custom\"", await StoredCopies(created.Id, "i1"));

            var response = await client.GetAsync("/api/collections");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);

            var fetched = (await response.Content.ReadFromJsonAsync<List<VersionedCollectionDto>>())!
                .Single(c => c.Collection.Id == created.Id).Collection;

            var item = Assert.Single(fetched.Items);
            // Order is preserved: a copy's position is what the item form and the
            // item page render, and STRING_AGG has no ordering of its own.
            Assert.Equal(["i1_c1", "i1_c2"], item.Copies.Select(c => c.Id));
            Assert.All(item.Copies, copy => Assert.Empty(copy.Custom));
            // And nothing else in the document was disturbed by the rewrite.
            Assert.Equal(["Good", "Mint"], item.Copies.Select(c => c.Condition));
            Assert.Equal([12m, 30m], item.Copies.Select(c => c.Price));
            Assert.Equal("1", Assert.Single(item.Custom).Value);
        }
        finally
        {
            // Never leave the shared database a step behind, or a row rewritten,
            // whatever failed.
            await MigrateTo(null);
            await RestoreCopies(before);
            await client.DeleteAsync($"/api/collections/{created.Id}");
        }
    }

    /// <summary>
    /// A group whose id is its display name used to make its collection refuse
    /// every save. The migration gives it an id the API accepts.
    /// </summary>
    /// <remarks>
    /// The old ids are written by hand, unlike the shapes above: migrating down
    /// cannot bring them back, because the rename does not record what it
    /// replaced.
    /// </remarks>
    [Fact]
    public async Task ACollectionWhoseGroupIdIsAName_CanBeSavedAfterTheMigration()
    {
        var client = await factory.CreateAuthenticatedClientAsync("marcus@example.com");
        var created = (await (await client.PostAsJsonAsync(
            "/api/collections",
            new CreateCollectionRequest("Named ids", "Rows from before")))
            .Content.ReadFromJsonAsync<CollectionDto>())!;

        try
        {
            (await client.PutCollectionAsync(created with
            {
                Groups =
                [
                    new GroupNodeDto("root", "Pokémon", null, []),
                    new GroupNodeDto("child", "Launch era", "root", []),
                    new GroupNodeDto("fine", "Fine", null, []),
                ],
                Sections = [new SectionDto("s1", "child", "Gold")],
                Items =
                [
                    new ItemDto("i1", "In the child", "", 1997, 45, "child", [], "", [], SectionId: "s1"),
                    new ItemDto("i2", "In the good one", "", 1997, 45, "fine", [], "", []),
                    new ItemDto("i3", "In none", "", 1997, 45, "", [], "", []),
                ],
            })).EnsureSuccessStatusCode();

            await MigrateTo(AfterTheBackfill);
            await using (var connection = new SqlConnection(factory.ConnectionString))
            {
                await connection.OpenAsync();
                await using var command = connection.CreateCommand();
                command.CommandText =
                    """
                    UPDATE Catalog.Groups SET ParentId = N'Pokémon' WHERE CollectionId = @c AND ParentId = N'root';
                    UPDATE Catalog.Groups SET Id = N'Pokémon' WHERE CollectionId = @c AND Id = N'root';
                    UPDATE Catalog.Groups SET Id = N'Launch era' WHERE CollectionId = @c AND Id = N'child';
                    UPDATE Catalog.Sections SET GroupId = N'Launch era' WHERE CollectionId = @c;
                    UPDATE Catalog.Items SET GroupId = N'Launch era' WHERE CollectionId = @c AND GroupId = N'child';
                    """;
                command.Parameters.AddWithValue("@c", created.Id);
                await command.ExecuteNonQueryAsync();
            }

            var legacy = (await client.GetVersionedCollectionsAsync()).Single(c => c.Collection.Id == created.Id);
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PutCollectionAsync(legacy.Collection)).StatusCode);

            await MigrateTo(null);

            var repaired = (await client.GetVersionedCollectionsAsync()).Single(c => c.Collection.Id == created.Id);
            // A page opened before the migration holds the old ids. Its save has
            // to be refused as stale rather than bring them back.
            Assert.NotEqual(legacy.Version, repaired.Version);
            Assert.Equal(HttpStatusCode.OK, (await client.PutCollectionAsync(repaired.Collection)).StatusCode);

            var root = repaired.Collection.Groups.Single(g => g.Name == "Pokémon");
            var child = repaired.Collection.Groups.Single(g => g.Name == "Launch era");
            Assert.Equal(root.Id, child.ParentId);
            Assert.Equal(child.Id, Assert.Single(repaired.Collection.Sections).GroupId);
            Assert.Equal([child.Id, "fine", ""], repaired.Collection.Items.Select(i => i.GroupId));
        }
        finally
        {
            await MigrateTo(null);
            await client.DeleteAsync($"/api/collections/{created.Id}");
        }
    }

    [Fact]
    public async Task EverySeededCollectionAndStoreChecklist_CanBeSavedUnchanged()
    {
        var client = await factory.CreateAuthenticatedClientAsync("marcus@example.com");
        var existing = (await client.GetCollectionsAsync()).Select(c => c.Id).ToHashSet();
        var listings = (await client.GetFromJsonAsync<List<StoreListingDto>>("/api/store/listings"))!;
        var imported = listings.Select(l => l.Id).Where(id => !existing.Contains(id)).ToList();
        Assert.NotEmpty(imported);

        try
        {
            foreach (var id in imported)
            {
                (await client.PostAsync($"/api/collections/import/{id}", null)).EnsureSuccessStatusCode();
            }

            foreach (var collection in await client.GetCollectionsAsync())
            {
                var response = await client.PutCollectionAsync(collection);
                Assert.True(
                    response.IsSuccessStatusCode,
                    $"{collection.Id}: {await response.Content.ReadAsStringAsync()}");
                Assert.All(
                    collection.Items.Where(i => i.GroupId.Length > 0),
                    item => Assert.Contains(collection.Groups, g => g.Id == item.GroupId));
            }
        }
        finally
        {
            foreach (var id in imported)
            {
                await client.DeleteAsync($"/api/collections/{id}");
            }
        }
    }
}
