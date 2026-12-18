"""Offline cryptographic regression. Keys, certificates, lists and documents exist in memory only."""
from datetime import datetime, timezone, timedelta
import importlib.util
import io
from pathlib import Path
from unittest.mock import patch
import unittest

from asn1crypto.keys import PrivateKeyInfo
from asn1crypto.x509 import Certificate
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from pyhanko.pdf_utils.generic import StreamObject
from pyhanko.pdf_utils.writer import PdfFileWriter, PageObject
from pyhanko.sign.signers import SimpleSigner, PdfSignatureMetadata, sign_pdf
from pyhanko.sign.timestamps import DummyTimeStamper
from pyhanko_certvalidator.registry import SimpleCertificateStore

spec = importlib.util.spec_from_file_location(
    "verifier", Path(__file__).resolve().parents[1] / "scripts" / "auco-pki.py")
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)
DER = serialization.Encoding.DER
now = datetime.now(timezone.utc)


def certificate(name, issuer=None, ca=False, timestamp=False):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(x509.NameOID.COUNTRY_NAME, "CO"),
                         x509.NameAttribute(x509.NameOID.ORGANIZATION_NAME, "TEST ONLY"),
                         x509.NameAttribute(x509.NameOID.COMMON_NAME, name)])
    issuer_name, issuer_key = (issuer[0].subject, issuer[1]) if issuer else (subject, key)
    cert = (x509.CertificateBuilder().issuer_name(issuer_name).subject_name(subject)
            .serial_number(x509.random_serial_number()).public_key(key.public_key())
            .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=30))
            .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(issuer_key.public_key()), critical=False)
            .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=not ca,
                key_encipherment=False, data_encipherment=False, key_agreement=False, key_cert_sign=ca,
                crl_sign=ca, encipher_only=False, decipher_only=False), critical=True))
    if timestamp:
        cert = cert.add_extension(x509.ExtendedKeyUsage([x509.ExtendedKeyUsageOID.TIME_STAMPING]), critical=True)
    return cert.sign(issuer_key, hashes.SHA256()), key


def revocations(issuer, revoked=None, expired=False):
    cert, key = issuer
    listing = (x509.CertificateRevocationListBuilder().issuer_name(cert.subject)
               .last_update(now - timedelta(hours=3))
               .next_update(now + timedelta(hours=-1 if expired else 1))
               .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(key.public_key()), critical=False))
    if revoked:
        entry = x509.RevokedCertificateBuilder().serial_number(revoked.serial_number)
        listing = listing.add_revoked_certificate(entry.revocation_date(now - timedelta(hours=2)).build())
    return listing.sign(key, hashes.SHA256()).public_bytes(DER)


def path(kind):
    root = certificate(kind+" root", ca=True)
    sub = certificate(kind+" intermediate", root, ca=True)
    leaf, key = certificate(kind+" signer", sub, timestamp=kind=="TSA")
    materials = [root[0].public_bytes(DER), sub[0].public_bytes(DER), revocations(root), revocations(sub)]
    pool = SimpleCertificateStore()
    pool.register(Certificate.load(materials[1]))
    keys = (Certificate.load(leaf.public_bytes(DER)),
            PrivateKeyInfo.load(key.private_bytes(DER, serialization.PrivateFormat.PKCS8,
                                                 serialization.NoEncryption())), pool)
    return materials, keys, leaf, sub


def document(count=6, mark=1):
    writer = PdfFileWriter()
    for n in range(count):
        stream = f"q {mark} 1 m {n} 1 l S Q\n".encode()
        ref = writer.add_object(StreamObject(stream_data=stream))
        writer.insert_page(PageObject(ref, [0, 0, 595, 842]))
    return writer


class ValidationTests(unittest.TestCase):
    def test_operator(self):
        verifier.require_operator({"organization_name": "MiContrato S.A.S.", "country_name": "CO",
                                   "organization_identifier": "NIT 901.431.536-3"})
        issued = {"common_name":"MICONTRATO S.A.S.", "country_name":"CO", "serial_number":"901431536"}
        verifier.require_operator(issued)
        for bad in [{**issued, "serial_number": "9014315364"},
                    {**issued, "organization_name":"TEST ONLY"},
                    {**issued, "organization_identifier":"999"},
                    {**issued, "serial_number":"text901431536"},
                    {**issued, "serial_number": None},
                    {"organization_name":"TEST ONLY", "country_name":"CO"},
                    {"organization_name":"MiContrato S.A.S.", "country_name":"US"},
                    {"organization_name":"MiContrato S.A.S.", "country_name":"CO", "organization_identifier":"999"}]:
            with self.assertRaises(ValueError):
                verifier.require_operator(bad)

    def test_all_checks(self):
        doc, signing, leaf, sub = path("PDF")
        timing, tsa, time_leaf, time_sub = path("TSA")
        signer = SimpleSigner(*signing)
        stamper = DummyTimeStamper(*tsa)
        trust = doc + timing
        signed = sign_pdf(document(7), PdfSignatureMetadata(field_name="test"), signer, timestamper=stamper).getvalue()
        unsigned_time = sign_pdf(document(7), PdfSignatureMetadata(field_name="test"), signer).getvalue()
        before, another = io.BytesIO(), io.BytesIO()
        document().write(before)
        document(mark=2).write(another)
        original = before.getvalue()
        with self.assertRaises(ValueError):
            verifier.verify(original, signed, trust)
        # Only this in-memory test scope ever trusts the two synthetic roots.
        pins = lambda values: tuple(verifier.sha(v) for v in values[:2])
        with patch.object(verifier, "GSE", pins(doc)), patch.object(verifier, "APED", pins(timing)):
            with self.assertRaises(ValueError):
                verifier.verify(original, signed, trust)
            with patch.object(verifier, "require_operator",
                              lambda profile: self.assertEqual(profile["organization_name"], "TEST ONLY")):
                check = verifier.verify(original, signed, trust)
                self.assertEqual(check["integrity"], "VERIFIED")
                self.assertEqual(check["signedSha256"], verifier.sha(signed))
                for bad in (signed+b"extra", unsigned_time, signed.replace(b"1 1 m",b"9 1 m",1)):
                    self.assertNotEqual(bad, signed)
                    with self.assertRaises(Exception):
                        verifier.verify(original, bad, trust)
                with self.assertRaises(ValueError):
                    verifier.verify(another.getvalue(), signed, trust)
                for index, value in [(3,revocations(sub,leaf)), (7,revocations(time_sub,time_leaf)),
                                     (3,revocations(sub, expired=True)), (7,revocations(time_sub, expired=True)),
                                     (3,trust[7]), (2,trust[2][:-1]+bytes([trust[2][-1]^1]))]:
                    invalid = trust[:]
                    invalid[index] = value
                    with self.assertRaises(Exception):
                        verifier.verify(original, signed, invalid)


if __name__ == "__main__":
    unittest.main()
