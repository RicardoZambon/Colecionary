using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using Vault.Application.Collections.Dtos;
using Vault.Application.Resources;

namespace Vault.IntegrationTests;

/// <summary>
/// Documents the database would refuse have to be refused by the validator
/// first: a 400 names the problem, a 500 tells the user nothing.
/// </summary>
/// <remarks>
/// Ids and e-mails are compared without case because the database's keys are.
/// </remarks>
[Collection(nameof(ApiCollection))]
public class BadDataTests(VaultApiFactory factory)
{
    private static readonly CultureInfo English = CultureInfo.GetCultureInfo("en");

    private const decimal LargestAmount = 9_999_999_999.99m;

    private static GroupNodeDto Group(string id) => new(id, "A group", null, []);

    private static ItemDto Item(string id, decimal value = 1, decimal price = 1) =>
        new(id, "An item", "", 1999, value, "", [], "", [], Copies: [new ItemCopyDto("c1", "Good", price)]);

    private static MemberDto Member(string email) => new("A person", email, "AP", "Viewer");

    public static TheoryData<string> Cases =>
        ["value", "price", "copy value", "groups", "sections", "items", "members"];

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task ADocumentTheDatabaseWouldRefuse_IsA400ThatNamesTheProblem(string what)
    {
        var client = await factory.CreateAuthenticatedClientAsync("marcus@example.com");
        var created = await CreateAsync(client);
        try
        {
            var (bad, message) = what switch
            {
                "value" => (created with { Items = [Item("a", value: LargestAmount + 0.01m)] }, (string?)null),
                "price" => (created with { Items = [Item("a", price: LargestAmount + 0.01m)] }, null),
                "copy value" => (created with
                {
                    Items = [Item("a") with { Copies = [new ItemCopyDto("c1", "Good", 1, LargestAmount + 0.01m)] }],
                }, null),
                "groups" => (created with { Groups = [Group("a"), Group("A")] }, nameof(Messages.GroupIdsMustBeUnique)),
                "sections" => (created with
                {
                    Groups = [Group("g")],
                    Sections = [new SectionDto("a", "g", "One"), new SectionDto("A", "g", "Two")],
                }, nameof(Messages.SectionIdsMustBeUnique)),
                "items" => (created with { Items = [Item("a"), Item("A")] }, nameof(Messages.ItemIdsMustBeUnique)),
                "members" => (created with
                {
                    Members = [Member("same@example.com"), Member("Same@example.com")],
                }, nameof(Messages.MemberEmailsMustBeUnique)),
                _ => throw new ArgumentOutOfRangeException(nameof(what)),
            };

            var response = await client.PutCollectionAsync(bad);

            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            if (message is not null)
            {
                Assert.Contains(Messages.In(message, English)!, await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
            }
        }
        finally
        {
            await client.DeleteAsync($"/api/collections/{created.Id}");
        }
    }

    [Fact]
    public async Task TheLargestAmountTheDatabaseHolds_IsAccepted()
    {
        var client = await factory.CreateAuthenticatedClientAsync("marcus@example.com");
        var created = await CreateAsync(client);
        try
        {
            (await client.PutCollectionAsync(created with
            {
                Items = [Item("a", LargestAmount, LargestAmount)],
            })).EnsureSuccessStatusCode();

            var saved = (await client.GetCollectionsAsync()).Single(c => c.Id == created.Id);
            Assert.Equal(LargestAmount, Assert.Single(saved.Items).Value);
        }
        finally
        {
            await client.DeleteAsync($"/api/collections/{created.Id}");
        }
    }

    [Fact]
    public async Task InvitingTheSameAddressTwice_IsA400AndInvitesNobody()
    {
        var client = await factory.CreateAuthenticatedClientAsync("marcus@example.com");
        var members = (await client.GetFromJsonAsync<List<MemberDto>>("/api/tenant/members"))!;

        var response = await client.PutAsJsonAsync(
            "/api/tenant/members",
            new List<MemberDto>([.. members, Member("twice@example.com"), Member("Twice@example.com")]));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains(
            Messages.In(nameof(Messages.MemberEmailsMustBeUnique), English)!,
            await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(
            members.Count,
            (await client.GetFromJsonAsync<List<MemberDto>>("/api/tenant/members"))!.Count);
    }

    private static async Task<CollectionDto> CreateAsync(HttpClient client) =>
        (await (await client.PostAsJsonAsync(
            "/api/collections", new CreateCollectionRequest("Bad data", "")))
            .Content.ReadFromJsonAsync<CollectionDto>())!;
}
