using SkiaSharp;
using Vault.Application.Abstractions;

namespace Vault.Infrastructure.Storage;

/// <summary>
/// <see cref="IImageDeriver"/> on SkiaSharp.
/// </summary>
/// <remarks>
/// SkiaSharp rather than ImageSharp, which was the first choice and is the more
/// ergonomic API: ImageSharp 4.x requires a paid Six Labors licence and emits a
/// build warning without one, and warnings are errors here. SkiaSharp is MIT
/// with no such condition, which is what a self-hosted MIT app can actually
/// ship. The cost is native assets — hence the
/// <c>SkiaSharp.NativeAssets.Linux.NoDependencies</c> reference, which carries
/// its own libSkiaSharp and so needs nothing added to the runtime image.
/// </remarks>
public sealed class SkiaImageDeriver : IImageDeriver
{
    /// <summary>
    /// Everything derived comes out as WebP: it carries photographs and
    /// transparency equally well, so one output format covers JPEG, PNG and AVIF
    /// sources without branching, and it is smaller than all three at the same
    /// perceived quality.
    /// </summary>
    public const string DerivedContentType = "image/webp";

    /// <summary>
    /// High enough that a photograph shows no artefacts at the sizes these
    /// variants render at, low enough to be worth doing at all.
    /// </summary>
    private const int Quality = 82;

    /// <summary>
    /// Refuses to decode absurdly large images. The upload cap is on *file* size,
    /// and a 5 MB file can hold a 30000×30000 image needing gigabytes once
    /// decoded — the classic decompression bomb. 50 megapixels is far above any
    /// camera a collector would use and far below where decoding hurts.
    /// </summary>
    private const long MaxPixels = 50_000_000;

    public bool CanDerive(string contentType) =>
        // GIF alone is excluded: resizing decodes the first frame and would drop
        // the animation, and a still silently replacing a moving picture is a
        // worse outcome than serving the original bytes at every size.
        !string.Equals(contentType, "image/gif", StringComparison.OrdinalIgnoreCase);

    public ImageDimensions? Measure(ReadOnlyMemory<byte> data)
    {
        using var stream = new SKMemoryStream(data.ToArray());
        using var codec = SKCodec.Create(stream);
        // Null for bytes Skia does not recognise as an image at all.
        if (codec is null)
        {
            return null;
        }

        // The size the picture is shown at, not the size its pixels are stored
        // at: a phone held upright stores a landscape frame plus a tag saying
        // "turn me", and every browser obeys the tag.
        return IsTurned(codec.EncodedOrigin)
            ? new ImageDimensions(codec.Info.Height, codec.Info.Width)
            : new ImageDimensions(codec.Info.Width, codec.Info.Height);
    }

    public DerivedImage Derive(ReadOnlyMemory<byte> data, int longestEdge, CancellationToken ct)
    {
        var declared = Measure(data)
            ?? throw new InvalidOperationException("Bytes are not a decodable image.");

        if ((long)declared.Width * declared.Height > MaxPixels)
        {
            throw new InvalidOperationException(
                $"Image is {declared.Width}×{declared.Height}, above the {MaxPixels:N0} pixel decode limit.");
        }

        ct.ThrowIfCancellationRequested();

        using var stream = new SKMemoryStream(data.ToArray());
        using var codec = SKCodec.Create(stream)
            ?? throw new InvalidOperationException("Bytes are not a decodable image.");
        var origin = codec.EncodedOrigin;
        using var source = SKBitmap.Decode(codec)
            ?? throw new InvalidOperationException("Image could not be decoded.");

        var (width, height) = Fit(source.Width, source.Height, longestEdge);

        using var resized = source.Resize(
            new SKImageInfo(width, height, SKColorType.Rgba8888, SKAlphaType.Premul),
            new SKSamplingOptions(SKCubicResampler.Mitchell))
            ?? throw new InvalidOperationException("Image could not be resized.");

        ct.ThrowIfCancellationRequested();

        // Turned after the resize, so the copy is of the small picture.
        using var upright = Upright(resized, origin);
        using var image = SKImage.FromBitmap(upright);
        using var encoded = image.Encode(SKEncodedImageFormat.Webp, Quality)
            ?? throw new InvalidOperationException("Image could not be encoded as WebP.");

        return new DerivedImage(
            encoded.ToArray(),
            DerivedContentType,
            new ImageDimensions(upright.Width, upright.Height));
    }

    /// <summary>
    /// The picture with its EXIF orientation applied to the pixels.
    /// </summary>
    /// <remarks>
    /// Skia decodes the pixels as stored and leaves the turn to the caller, and
    /// the WebP written here carries no EXIF. Skipping this step loses the turn
    /// for good: an upright phone photo is then sideways on every card and
    /// banner, while the original still opens correctly.
    /// </remarks>
    private static SKBitmap Upright(SKBitmap stored, SKEncodedOrigin origin)
    {
        var (w, h) = IsTurned(origin) ? (stored.Height, stored.Width) : (stored.Width, stored.Height);

        // Maps a stored pixel to where it is shown, in a w×h picture.
        SKMatrix matrix = origin switch
        {
            SKEncodedOrigin.TopRight => new(-1, 0, w, 0, 1, 0, 0, 0, 1),
            SKEncodedOrigin.BottomRight => new(-1, 0, w, 0, -1, h, 0, 0, 1),
            SKEncodedOrigin.BottomLeft => new(1, 0, 0, 0, -1, h, 0, 0, 1),
            SKEncodedOrigin.LeftTop => new(0, 1, 0, 1, 0, 0, 0, 0, 1),
            SKEncodedOrigin.RightTop => new(0, -1, w, 1, 0, 0, 0, 0, 1),
            SKEncodedOrigin.RightBottom => new(0, -1, w, -1, 0, h, 0, 0, 1),
            SKEncodedOrigin.LeftBottom => new(0, 1, 0, -1, 0, h, 0, 0, 1),
            _ => SKMatrix.Identity,
        };

        var upright = new SKBitmap(new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul));
        using var canvas = new SKCanvas(upright);
        canvas.Clear(SKColors.Transparent);
        canvas.SetMatrix(matrix);
        canvas.DrawBitmap(stored, 0, 0, new SKSamplingOptions(SKFilterMode.Nearest));
        canvas.Flush();
        return upright;
    }

    /// <summary>True for the four orientations that swap width and height.</summary>
    private static bool IsTurned(SKEncodedOrigin origin) =>
        origin is SKEncodedOrigin.LeftTop
            or SKEncodedOrigin.RightTop
            or SKEncodedOrigin.RightBottom
            or SKEncodedOrigin.LeftBottom;

    /// <summary>
    /// The size that fits inside a <paramref name="longestEdge"/> square,
    /// preserving aspect ratio and **never enlarging** — inventing pixels makes
    /// a bigger file that looks worse than the original stretched by the browser.
    /// Rounds up to at least 1px so an extreme panorama cannot derive to zero.
    /// </summary>
    private static (int Width, int Height) Fit(int width, int height, int longestEdge)
    {
        var longest = Math.Max(width, height);
        if (longest <= longestEdge)
        {
            return (width, height);
        }

        var scale = (double)longestEdge / longest;
        return (Math.Max(1, (int)Math.Round(width * scale)), Math.Max(1, (int)Math.Round(height * scale)));
    }
}
