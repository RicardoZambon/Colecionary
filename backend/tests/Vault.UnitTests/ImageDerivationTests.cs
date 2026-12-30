using SkiaSharp;
using Vault.Application.Abstractions;
using Vault.Domain.Enums;
using Vault.Infrastructure.Storage;

namespace Vault.UnitTests;

/// <summary>
/// Resizing, and the on-disk layout the resized copies live in. No database and
/// no container, so CI catches a regression in either.
/// </summary>
public sealed class ImageDerivationTests : IDisposable
{
    private readonly string _root =
        Path.Combine(Path.GetTempPath(), $"vault-derive-tests-{Guid.NewGuid():N}");

    private readonly SkiaImageDeriver _deriver = new();

    /// <summary>A real PNG of the given size — the deriver decodes for real.</summary>
    private static byte[] Png(int width, int height)
    {
        using var bitmap = new SKBitmap(width, height);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.CornflowerBlue);
        using var image = SKImage.FromBitmap(bitmap);
        using var data = image.Encode(SKEncodedImageFormat.Png, 100);
        return data.ToArray();
    }

    [Fact]
    public void Measure_ReadsTheIntrinsicSize()
    {
        Assert.Equal(new ImageDimensions(640, 480), _deriver.Measure(Png(640, 480)));
    }

    [Fact]
    public void Measure_IsNullForBytesThatAreNotAnImage()
    {
        // What the upload path uses to reject a file the browser mislabelled.
        Assert.Null(_deriver.Measure(new byte[] { 0x00, 0x01, 0x02, 0x03 }));
    }

    [Fact]
    public void Derive_FitsInsideTheLongestEdge_PreservingAspectRatio()
    {
        var result = _deriver.Derive(Png(4000, 2000), ImageVariants.ThumbEdge, default);

        Assert.Equal(ImageVariants.ThumbEdge, result.Size.Width);
        Assert.Equal(ImageVariants.ThumbEdge / 2, result.Size.Height);
    }

    [Fact]
    public void Derive_FitsAPortraitByItsHeight()
    {
        // "Longest edge" is not "width" — a portrait photo has to be bounded by
        // the other dimension or it comes out taller than the box it fits in.
        var result = _deriver.Derive(Png(1000, 3000), 300, default);

        Assert.Equal(300, result.Size.Height);
        Assert.Equal(100, result.Size.Width);
    }

    [Fact]
    public void Derive_NeverEnlarges()
    {
        // Upscaling produces a bigger file that looks worse than letting the
        // browser stretch the original.
        var result = _deriver.Derive(Png(120, 90), ImageVariants.DisplayEdge, default);

        Assert.Equal(120, result.Size.Width);
        Assert.Equal(90, result.Size.Height);
    }

    [Fact]
    public void Derive_ProducesWebpWhateverWentIn()
    {
        var result = _deriver.Derive(Png(800, 600), 400, default);

        Assert.Equal("image/webp", result.ContentType);
        Assert.Equal(new ImageDimensions(400, 300), _deriver.Measure(result.Bytes));
    }

    [Fact]
    public void Derive_ActuallyShrinksTheBytes()
    {
        // The whole point of the feature: a surface must download less than the
        // original, not merely a differently-shaped file of the same size.
        var original = Png(2400, 1800);
        var result = _deriver.Derive(original, ImageVariants.ThumbEdge, default);

        Assert.True(
            result.Bytes.Length < original.Length,
            $"derived {result.Bytes.Length} bytes was not smaller than {original.Length}");
    }

    /// <summary>
    /// A 40×20 JPEG, red on the left and blue on the right, tagged with an EXIF
    /// orientation — what a phone writes when it is held upright.
    /// </summary>
    private static byte[] JpegWithOrientation(byte orientation)
    {
        using var bitmap = new SKBitmap(40, 20);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Blue);
        using var red = new SKPaint { Color = SKColors.Red };
        canvas.DrawRect(new SKRect(0, 0, 20, 20), red);
        canvas.Flush();
        using var image = SKImage.FromBitmap(bitmap);
        using var data = image.Encode(SKEncodedImageFormat.Jpeg, 100);
        var jpeg = data.ToArray();

        // APP1: "Exif\0\0", a big-endian TIFF header, and one IFD entry —
        // tag 0x0112 (orientation), type SHORT, count 1.
        byte[] exif =
        [
            0xFF, 0xE1, 0x00, 0x22,
            0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
            0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
            0x00, 0x01,
            0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00,
        ];
        return [.. jpeg[..2], .. exif, .. jpeg[2..]];
    }

    [Theory]
    // Upright, mirrored, upside down, and the two a phone actually writes.
    [InlineData(1, 40, 20, "red", "blue")]
    [InlineData(2, 40, 20, "blue", "red")]
    [InlineData(3, 40, 20, "blue", "red")]
    [InlineData(4, 40, 20, "red", "blue")]
    [InlineData(5, 20, 40, "red", "blue")]
    [InlineData(6, 20, 40, "red", "blue")]
    [InlineData(7, 20, 40, "blue", "red")]
    [InlineData(8, 20, 40, "blue", "red")]
    public void Derive_TurnsThePhotoUpright(
        byte orientation, int width, int height, string first, string last)
    {
        // The rendition carries no EXIF, so the turn has to be in the pixels:
        // nothing downstream can recover it once the tag is gone.
        var result = _deriver.Derive(JpegWithOrientation(orientation), 400, default);

        Assert.Equal(new ImageDimensions(width, height), result.Size);
        using var decoded = SKBitmap.Decode(result.Bytes);
        Assert.Equal((width, height), (decoded.Width, decoded.Height));
        // First and last along the longer edge: left/right, or top/bottom.
        Assert.Equal(first, Dominant(decoded.GetPixel(4, 4)));
        Assert.Equal(last, Dominant(decoded.GetPixel(width - 5, height - 5)));

        static string Dominant(SKColor c) => c.Red > c.Blue ? "red" : "blue";
    }

    [Fact]
    public void Measure_AnswersTheSizeThePhotoIsShownAt()
    {
        Assert.Equal(new ImageDimensions(20, 40), _deriver.Measure(JpegWithOrientation(6)));
        Assert.Equal(new ImageDimensions(40, 20), _deriver.Measure(JpegWithOrientation(3)));
    }

    [Fact]
    public async Task Store_ReplacesARenditionCachedByAnEarlierRevision()
    {
        var root = Directory.CreateTempSubdirectory("vault-revision-");
        try
        {
            var (tenant, image) = (Guid.NewGuid(), Guid.NewGuid());
            var derived = Path.Combine(root.FullName, tenant.ToString("D"), FileSystemImageStore.DerivedDirectory);
            Directory.CreateDirectory(derived);
            var stale = Path.Combine(derived, $"{image:D}_thumb.webp");
            var otherVariant = Path.Combine(derived, $"{image:D}_display.webp");
            await File.WriteAllBytesAsync(stale, [1]);
            await File.WriteAllBytesAsync(otherVariant, [1]);
            var store = new FileSystemImageStore(root.FullName);

            Assert.Null(await store.OpenDerivedAsync(tenant, image, ImageVariant.Thumb, "image/webp", default));

            await store.SaveDerivedAsync(tenant, image, ImageVariant.Thumb, "image/webp", new byte[] { 2 }, default);

            await using (var served = await store.OpenDerivedAsync(tenant, image, ImageVariant.Thumb, "image/webp", default))
            {
                Assert.Equal(2, served!.ReadByte());
            }

            Assert.False(File.Exists(stale));
            Assert.True(File.Exists(otherVariant));
        }
        finally
        {
            root.Delete(recursive: true);
        }
    }

    [Fact]
    public void CanDerive_RefusesGif_SoAnimationSurvives()
    {
        Assert.False(_deriver.CanDerive("image/gif"));
        Assert.True(_deriver.CanDerive("image/jpeg"));
        Assert.True(_deriver.CanDerive("image/png"));
        Assert.True(_deriver.CanDerive("image/webp"));
    }

    [Fact]
    public async Task Derived_FilesSitBesideTheOriginals_NotAmongThem()
    {
        // The export walks the tenant's own directory for originals; a derived
        // copy landing there would end up inside every backup.
        var store = new FileSystemImageStore(_root);
        var tenant = Guid.NewGuid();
        var image = Guid.NewGuid();

        await store.SaveAsync(tenant, image, "image/png", Png(10, 10), default);
        await store.SaveDerivedAsync(
            tenant, image, ImageVariant.Thumb, "image/webp", new byte[] { 1, 2, 3 }, default);

        var originals = Path.Combine(_root, tenant.ToString("D"));
        Assert.Single(Directory.GetFiles(originals));
        Assert.True(File.Exists(
            Path.Combine(originals, FileSystemImageStore.DerivedDirectory, $"{image:D}_thumb.{FileSystemImageStore.DerivedRevision}.webp")));
    }

    [Fact]
    public async Task Derived_IsReadBackPerVariant()
    {
        var store = new FileSystemImageStore(_root);
        var tenant = Guid.NewGuid();
        var image = Guid.NewGuid();

        await store.SaveDerivedAsync(
            tenant, image, ImageVariant.Thumb, "image/webp", new byte[] { 0xA }, default);
        await store.SaveDerivedAsync(
            tenant, image, ImageVariant.Display, "image/webp", new byte[] { 0xB }, default);

        Assert.Equal(0xA, await FirstByteAsync(store, tenant, image, ImageVariant.Thumb));
        Assert.Equal(0xB, await FirstByteAsync(store, tenant, image, ImageVariant.Display));
    }

    [Fact]
    public async Task Derived_IsNullBeforeItHasBeenGenerated()
    {
        // The state every pre-existing image and every archive import starts in.
        var store = new FileSystemImageStore(_root);
        var stream = await store.OpenDerivedAsync(
            Guid.NewGuid(), Guid.NewGuid(), ImageVariant.Thumb, "image/webp", default);

        Assert.Null(stream);
    }

    private static async Task<int> FirstByteAsync(
        FileSystemImageStore store,
        Guid tenant,
        Guid image,
        ImageVariant variant)
    {
        await using var stream = await store.OpenDerivedAsync(tenant, image, variant, "image/webp", default);
        Assert.NotNull(stream);
        return stream.ReadByte();
    }

    public void Dispose()
    {
        if (Directory.Exists(_root))
        {
            Directory.Delete(_root, recursive: true);
        }
    }
}
