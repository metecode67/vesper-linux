import java.math.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.regex.*;
import java.util.stream.*;
import java.util.zip.*;

/** Prints the same everywhere: numbers, strings, collections, threads, garbage collection, exceptions, checksums. */
public class Check {
    sealed interface Shape permits Circle, Rect {}
    record Circle(double r) implements Shape {}
    record Rect(double w, double h) implements Shape {}
    static double area(Shape s) { return switch (s) { case Circle c -> Math.PI * c.r() * c.r(); case Rect(double w, double h) -> w * h; }; }
    static String hex(byte[] b) { return HexFormat.of().formatHex(b); }
    static int depth(int n) { return n == 0 ? 0 : 1 + depth(n - 1); }
    static long mix(long h, long v) { h ^= v; h *= 0x100000001b3L; return Long.rotateLeft(h, 13); }

    public static void main(String[] args) throws Exception {
        long h = 7;
        for (int i = 1; i < 3000000; i++) h = mix(h, i * 31L / (i % 97 + 1) + i % 13 ^ (i << i % 31) ^ (long) i >>> 3);
        System.out.println("integers " + Long.toHexString(h));
        double d = 0; float f = 1;
        for (int i = 1; i < 400000; i++) { d += Math.sin(i) * Math.sqrt(i) / Math.log(i + 1); f = f * 1.0001f + (float) i / 7; if (f > 1e9f) f = 1; }
        System.out.println("floats " + d + " " + f + " " + (int) 3e10 + " " + (long) Double.NaN + " " + Math.floorMod(-7, 3) + " " + Math.fma(1.1, 2.2, 3.3));
        System.out.println(String.format(Locale.ROOT, "%08.3f|%-6s|%x|%,d|%e", 3.14159, "ab", 255, 1234567, 12345.678));
        BigInteger b = BigInteger.ONE; for (int i = 1; i <= 300; i++) b = b.multiply(BigInteger.valueOf(i));
        System.out.println("300! " + hex(MessageDigest.getInstance("SHA-256").digest(b.toByteArray())) + " " + new BigDecimal(2).sqrt(new MathContext(40)) + " " + b.mod(BigInteger.valueOf(1000003)) + " " + BigInteger.TWO.modPow(BigInteger.valueOf(65537), BigInteger.valueOf(1000000007)));
        byte[] data = new byte[1 << 20]; new Random(5).nextBytes(data);
        for (String a : new String[] { "MD5", "SHA-1", "SHA-512", "SHA3-256" }) System.out.println(a + " " + hex(MessageDigest.getInstance(a).digest(data)));
        CRC32 crc = new CRC32(); crc.update(data); Adler32 ad = new Adler32(); ad.update(data); CRC32C c32 = new CRC32C(); c32.update(data);
        System.out.println("crc " + Long.toHexString(crc.getValue()) + " " + Long.toHexString(ad.getValue()) + " " + Long.toHexString(c32.getValue()));
        var aes = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding"); aes.init(1, new javax.crypto.spec.SecretKeySpec(new byte[16], "AES"), new javax.crypto.spec.IvParameterSpec(new byte[16]));
        System.out.println("aes " + hex(MessageDigest.getInstance("MD5").digest(aes.doFinal(data))) + " " + hex(MessageDigest.getInstance("MD5").digest(Base64.getEncoder().encode(data))));
        TreeMap<String, List<Integer>> m = new TreeMap<>(); for (int i = 0; i < 50000; i++) m.computeIfAbsent("k" + i * 7919 % 1000, k -> new ArrayList<>()).add(i);
        System.out.println("map " + m.size() + " " + m.values().stream().mapToInt(List::hashCode).sum() + " " + m.firstEntry().getValue().subList(0, 3));
        System.out.println("streams " + IntStream.range(0, 100000).filter(i -> i % 3 == 0).boxed().collect(Collectors.groupingBy(i -> i % 10, TreeMap::new, Collectors.summingLong(i -> i))));
        StringBuilder sb = new StringBuilder(); for (int i = 0; i < 20000; i++) sb.append((char) ('a' + i * 31 % 26)).append(i % 100 == 0 ? "ä€𝄞" : "");
        String s = sb.toString(); Matcher t = Pattern.compile("([a-e]+)f(?=g|.)").matcher(s); int n = 0; while (t.find()) n += t.group(1).length();
        System.out.println("text " + s.hashCode() + " " + n + " " + s.toUpperCase(Locale.ROOT).hashCode() + " " + s.getBytes(StandardCharsets.UTF_8).length + " " + s.codePoints().count() + " " + s.indexOf("zebra") + " " + new StringBuilder(s).reverse().toString().hashCode());
        Object[] keep = new Object[1000]; for (int i = 0; i < 1500000; i++) keep[i * 7 % 1000] = new int[] { i, i * 2 }; long sum = 0; for (Object o : keep) sum += ((int[]) o)[1];
        System.out.println("garbage " + sum + " " + depth(5000));
        int caught = 0; for (int i = 0; i < 20000; i++) try { if (i % 3 == 0) throw new IllegalStateException("x" + i); if (i % 3 == 1) caught += ((Object[]) new Integer[1])[i % 2].hashCode(); caught += 1 / (i % 2); } catch (ArithmeticException | NullPointerException | ArrayIndexOutOfBoundsException | IllegalStateException e) { caught += e.getClass().getSimpleName().length(); }
        System.out.println("exceptions " + caught);
        try { Object o = "s"; Integer x = (Integer) o; } catch (ClassCastException e) { System.out.println("cast " + e.getMessage().startsWith("class java.lang.String")); }
        try { depth(100000000); } catch (StackOverflowError e) { System.out.println("stack overflow caught"); }
        try (var pool = Executors.newFixedThreadPool(6)) {
            var fs = new ArrayList<Future<Long>>(); AtomicLong at = new AtomicLong(); ConcurrentHashMap<Integer, Integer> cm = new ConcurrentHashMap<>();
            for (int k = 0; k < 24; k++) { int q = k; fs.add(pool.submit(() -> { long r = q; for (int i = 0; i < 20000; i++) { r = mix(r, i); at.addAndGet(i & 3); cm.merge(i % 100, 1, Integer::sum); } return r; })); }
            long x = 0; for (var fu : fs) x ^= fu.get(); System.out.println("threads " + Long.toHexString(x) + " " + at.get() + " " + cm.values().stream().mapToInt(i -> i).sum());
        }
        var done = new CountDownLatch(500); var hits = new LongAdder(); for (int i = 0; i < 500; i++) Thread.ofVirtual().start(() -> { try { Thread.sleep(1); } catch (InterruptedException e) {} hits.increment(); done.countDown(); }); done.await(); System.out.println("virtual threads " + hits.sum());
        System.out.println("shapes " + Stream.of(new Circle(1.5), new Rect(2, 3)).mapToDouble(Check::area).sum());
        var def = new Deflater(9); def.setInput(s.getBytes("UTF-8")); def.finish(); byte[] z = new byte[60000]; int l = def.deflate(z); var inf = new Inflater(); inf.setInput(z, 0, l); byte[] back = new byte[100000]; System.out.println("deflate " + l + " " + new String(back, 0, inf.inflate(back), "UTF-8").equals(s));
    }
}
