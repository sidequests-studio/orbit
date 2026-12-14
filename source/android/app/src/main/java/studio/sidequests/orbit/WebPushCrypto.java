package studio.sidequests.orbit;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * 0.74.0: opens a push the server sealed for this phone (RFC 8291, "aes128gcm" — the same as for browsers; see
 * encryptPushPayload in server/push.ts). Firebase carries the sealed bytes; only this phone's key opens them.
 * Plain Java (no Android classes), so it can be checked on a PC.
 */
final class WebPushCrypto {
    private WebPushCrypto() {}

    /** The message inside `body`, for this phone's key pair (P-256) and auth secret (16 bytes). */
    static byte[] open(KeyPair keys, byte[] auth, byte[] body) throws GeneralSecurityException {
        if (body.length < 21) throw new GeneralSecurityException("Push too short");
        byte[] salt = Arrays.copyOfRange(body, 0, 16);
        int idLength = body[20] & 0xff;
        int start = 21 + idLength;
        if (idLength != 65 || body.length < start + 17) throw new GeneralSecurityException("Push malformed");
        byte[] serverPublic = Arrays.copyOfRange(body, 21, start);
        ECPublicKey mine = (ECPublicKey) keys.getPublic();
        byte[] myPublic = point(mine);

        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(keys.getPrivate());
        agreement.doPhase(publicKey(serverPublic, mine.getParams()), true);
        byte[] secret = agreement.generateSecret();

        byte[] ikm = hkdf(auth, secret, concat(ascii("WebPush: info\0"), myPublic, serverPublic), 32);
        byte[] cek = hkdf(salt, ikm, ascii("Content-Encoding: aes128gcm\0"), 16);
        byte[] nonce = hkdf(salt, ikm, ascii("Content-Encoding: nonce\0"), 12);
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(cek, "AES"), new GCMParameterSpec(128, nonce));
        byte[] padded = aes.doFinal(body, start, body.length - start);
        // One record: the message, 0x02 (the last record), then any zero padding.
        int end = padded.length - 1;
        while (end >= 0 && padded[end] == 0) end--;
        if (end < 0 || padded[end] != 2) throw new GeneralSecurityException("Push padding");
        return Arrays.copyOf(padded, end);
    }

    /** The public key as the server takes it: 0x04, X, Y (65 bytes). */
    static byte[] point(ECPublicKey key) {
        byte[] out = new byte[65];
        out[0] = 4;
        put32(key.getW().getAffineX(), out, 1);
        put32(key.getW().getAffineY(), out, 33);
        return out;
    }

    static ECPublicKey publicKey(byte[] point, ECParameterSpec params) throws GeneralSecurityException {
        if (point.length != 65 || point[0] != 4) throw new GeneralSecurityException("Not an uncompressed P-256 key");
        BigInteger x = new BigInteger(1, Arrays.copyOfRange(point, 1, 33));
        BigInteger y = new BigInteger(1, Arrays.copyOfRange(point, 33, 65));
        return (ECPublicKey) KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(x, y), params));
    }

    /** HKDF-SHA-256 (RFC 5869) for up to 32 bytes: one block. */
    static byte[] hkdf(byte[] salt, byte[] ikm, byte[] info, int length) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        mac.update(info);
        mac.update((byte) 1);
        return Arrays.copyOf(mac.doFinal(), length);
    }

    private static void put32(BigInteger value, byte[] out, int at) {
        byte[] bytes = value.toByteArray();
        int length = Math.min(bytes.length, 32);
        System.arraycopy(bytes, bytes.length - length, out, at + 32 - length, length);
    }

    private static byte[] ascii(String text) {
        return text.getBytes(StandardCharsets.US_ASCII);
    }

    private static byte[] concat(byte[]... parts) {
        int length = 0;
        for (byte[] part : parts) length += part.length;
        byte[] out = new byte[length];
        int at = 0;
        for (byte[] part : parts) {
            System.arraycopy(part, 0, out, at, part.length);
            at += part.length;
        }
        return out;
    }
}
