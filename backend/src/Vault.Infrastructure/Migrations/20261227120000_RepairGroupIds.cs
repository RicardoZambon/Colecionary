using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Vault.Infrastructure.Migrations
{
    /// <summary>
    /// Gives a valid id to every group whose id the API refuses, and rewrites
    /// every reference to it.
    /// </summary>
    /// <remarks>
    /// <para>
    /// A Store checklist and one demo collection used a group's display name as
    /// its id. A name with a space or an accent fails validation, and a save
    /// sends the whole collection, so those collections refused every edit.
    /// </para>
    /// <para>
    /// The binary collation is what makes the character class mean what
    /// <c>IdRules.PublicId</c> means; the database default would let an accented
    /// letter pass as a plain one. References are compared the same way, because
    /// the application compares ids byte by byte.
    /// </para>
    /// <para>
    /// The collection's version moves with the ids. Without that, a page opened
    /// before the deploy could still save, and would put the old ids back.
    /// </para>
    /// </remarks>
    public partial class RepairGroupIds : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                """
                DECLARE @renamed TABLE (
                    TenantId uniqueidentifier NOT NULL,
                    CollectionId nvarchar(64) NOT NULL,
                    OldId nvarchar(64) COLLATE Latin1_General_BIN2 NOT NULL,
                    NewId nvarchar(64) NOT NULL);

                INSERT INTO @renamed (TenantId, CollectionId, OldId, NewId)
                SELECT TenantId, CollectionId, Id,
                       LOWER(N'g' + LEFT(REPLACE(CONVERT(nvarchar(36), NEWID()), N'-', N''), 15))
                FROM Catalog.Groups
                WHERE Id COLLATE Latin1_General_BIN2 LIKE N'%[^A-Za-z0-9_.:-]%';

                UPDATE g SET g.ParentId = r.NewId
                FROM Catalog.Groups AS g
                JOIN @renamed AS r
                  ON r.TenantId = g.TenantId AND r.CollectionId = g.CollectionId
                 AND r.OldId = g.ParentId COLLATE Latin1_General_BIN2;

                UPDATE s SET s.GroupId = r.NewId
                FROM Catalog.Sections AS s
                JOIN @renamed AS r
                  ON r.TenantId = s.TenantId AND r.CollectionId = s.CollectionId
                 AND r.OldId = s.GroupId COLLATE Latin1_General_BIN2;

                UPDATE i SET i.GroupId = r.NewId
                FROM Catalog.Items AS i
                JOIN @renamed AS r
                  ON r.TenantId = i.TenantId AND r.CollectionId = i.CollectionId
                 AND r.OldId = i.GroupId COLLATE Latin1_General_BIN2;

                UPDATE g SET g.Id = r.NewId
                FROM Catalog.Groups AS g
                JOIN @renamed AS r
                  ON r.TenantId = g.TenantId AND r.CollectionId = g.CollectionId
                 AND r.OldId = g.Id COLLATE Latin1_General_BIN2;

                UPDATE c SET c.Version = c.Version + 1
                FROM Catalog.Collections AS c
                WHERE EXISTS (
                    SELECT 1 FROM @renamed AS r
                    WHERE r.TenantId = c.TenantId AND r.CollectionId = c.Id);
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Nothing to undo: the schema did not change, an older build reads
            // the new ids as well, and the old ones are what made it fail.
        }
    }
}
