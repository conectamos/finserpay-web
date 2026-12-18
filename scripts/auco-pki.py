"""Offline AUCO evidence validation. No external lookups, user paths or PDF extraction."""
from datetime import datetime, timezone, timedelta
from hashlib import sha256
from io import BytesIO
import json
import logging
import re
import sys
import unicodedata

logging.disable(logging.CRITICAL)

from asn1crypto.crl import CertificateList
from asn1crypto.x509 import Certificate
from pyhanko.pdf_utils import generic
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext


# Independently checked on 2026-12-17 against the GSE and APED public repositories.
# Never trust a certificate or a revocation distribution URL based on the PDF alone.
GSE = ("7c1ca551312ea02ef1d63a4f5654d03fd04f6f327c8e2e03521a22697ab79843",
       "709901c91d8fb292db81b7048b0b06e5a2aa14597dcac4dfbe6bdd9049d8e201")
APED = ("10b5f9c23b5a8da99e73b663147da71e4db1751272068833daf312ce686ac32f",
        "617df207c51979d14eb35e05afe7530c3002909cf1fd333f70ffc189df1bc662")
DIGESTS = {"sha256", "sha384", "sha512"}


def require(ok):
    if not ok:
        raise ValueError("REVIEW")


def sha(value):
    return sha256(value).hexdigest()


def context(roots, inputs, now):
    root, sub, root_list, sub_list = inputs
    require((sha(root), sha(sub)) == roots)
    issuers = [Certificate.load(der, strict=True) for der in (root, sub)]
    lists = []
    for der, issuer in zip((root_list, sub_list), issuers):
        crl = CertificateList.load(der, strict=True)
        details = crl["tbs_cert_list"]
        require(crl.issuer == issuer.subject)
        require(details["this_update"].native <= now < details["next_update"].native)
        lists.append(crl)
    # pyHanko validates CRL signatures, issuing chains and revocation.
    return ValidationContext(trust_roots=issuers[:1], other_certs=issuers[1:],
                             crls=lists, allow_fetching=False, revocation_mode="require")


def chain(status, pins):
    require(status and status.intact and status.valid and status.trusted
            and not status.revoked and status.md_algorithm in DIGESTS)
    certs = list(status.validation_path.iter_certs(include_root=True))
    require(len(certs) == 3 and tuple(sha(c.dump()) for c in certs[:2]) == pins
            and certs[-1].dump() == status.signing_cert.dump())


def require_operator(subject):
    # https://www.auco.ai/tyc/ identifies MICONTRATO S.A.S. as AUCO's operator.
    # An arbitrary GSE certificate or a string in the PDF is insufficient.
    # GSE also issues the legal name as CN with the NIT in serialNumber.
    # Never fall back to CN when a conflicting organization is supplied.
    organization = subject.get("organization_name")
    name = organization if organization is not None else subject.get("common_name")
    require(subject.get("country_name") == "CO" and isinstance(name, str))
    norm = unicodedata.normalize("NFC", name).upper()
    require(re.sub(r"[.\s]", "", norm) == "MICONTRATOSAS")
    identifiers = [subject[k] for k in ("organization_identifier", "2.5.4.97") if k in subject]
    if organization is None or not identifiers:
        identifiers.append(subject.get("serial_number"))
    for nit in identifiers:
        require(isinstance(nit, str) and re.fullmatch(
            r"(?:NIT\s*)?(?:901431536|901\.431\.536)(?:-?3)?", nit.strip().upper()))


def streams(reader, index):
    ref, _ = reader.find_page_for_modification(index)
    page = ref.get_object()
    require("/AA" not in page)
    contents = page["/Contents"]
    if isinstance(contents, generic.ArrayObject):
        return b"".join(part.get_object().data for part in contents)
    return contents.data


def verify(original, signed, trust):
    require(len(trust) == 8)
    now = datetime.now(timezone.utc)
    before = PdfFileReader(BytesIO(original), strict=True)
    after = PdfFileReader(BytesIO(signed), strict=True)
    require(before.root["/Pages"]["/Count"] == 6 and after.root["/Pages"]["/Count"] == 7)
    require(not any(key in after.root for key in ("/AA", "/OpenAction", "/OCProperties")))
    if "/Names" in after.root:
        require(not any(key in after.root["/Names"] for key in ("/JavaScript", "/EmbeddedFiles")))
    signature, = after.embedded_signatures
    require(signature.signed_revision + 1 == after.total_revisions)
    result = validate_pdf_signature(signature, signer_validation_context=context(GSE, trust[:4], now),
                                    ts_validation_context=context(APED, trust[4:], now))
    require(result.bottom_line and result.coverage.name == "ENTIRE_FILE"
            and result.modification_level.name == "NONE")
    chain(result, GSE)
    require_operator(result.signing_cert.subject.native)
    ts = result.timestamp_validity
    chain(ts, APED)
    require(ts.timestamp <= now + timedelta(minutes=5))
    for i in range(6):
        source = streams(before, i)
        require(source and source in streams(after, i))
    return dict(integrity="VERIFIED", coverage="ENTIRE_FILE", revocationChecked=True,
                timestampChecked=True, operatorChecked=True, originalSha256=sha(original),
                signedSha256=sha(signed))


def frame(stream, maximum):
    size = int.from_bytes(stream.read(4), "big")
    require(0 < size <= maximum * 1024 * 1024)
    data = stream.read(size)
    require(len(data) == size)
    return data


if __name__ == "__main__":
    try:
        if sys.platform == "linux":
            import resource
            resource.setrlimit(resource.RLIMIT_AS, (768 * 1024**2, 768 * 1024**2))
            resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
        stdin = sys.stdin.buffer
        source = frame(stdin, 10)
        result = frame(stdin, 24)
        evidence = [frame(stdin, 5) for _ in range(8)]
        require(not stdin.read(1))
        print(json.dumps(verify(source, result, evidence)))
    except Exception:
        print('{"integrity":"REVIEW"}')
        sys.exit(1)
