import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export type AdmitCardPdfInput = {
  admitCardId: string;
  version: number;
  candidateId: string;
  applicationNumber?: string | null;
  fullName: string;
  dateOfBirth: string;
  accessibilityNeeds: string;
  photoBuffer?: Buffer | null;
  examName: string;
  examDate: string;
  centreName: string;
  centreCode: string;
  centreAddress: string;
  shiftNumber: number;
  shiftCode: string;
  shiftStartTime: string;
  shiftEndTime: string;
  verificationToken: string;
  issuedAt: Date;
};

export async function renderAdmitCardPdf(
  input: AdmitCardPdfInput,
): Promise<Buffer> {
  const qrPayload = JSON.stringify({
    admitCardId: input.admitCardId,
    candidateId: input.candidateId,
    token: input.verificationToken,
  });
  const qrBuffer = await QRCode.toBuffer(qrPayload, {
    type: "png",
    width: 140,
    margin: 1,
  });

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // Header banner
    doc
      .rect(48, 44, 499, 54)
      .fill("#17243b");
    doc
      .fillColor("#ffffff")
      .font("Helvetica-Bold")
      .fontSize(17)
      .text("PARIKSHAHUB RECRUITMENT BOARD", 64, 56);
    doc
      .font("Helvetica")
      .fontSize(10)
      .text("OFFICIAL EXAMINATION ADMIT CARD (E-HALL TICKET)", 64, 78);

    // Metadata bar
    doc.fillColor("#1c2434").font("Helvetica-Bold").fontSize(12);
    doc.text(input.examName, 48, 114);
    doc
      .font("Helvetica")
      .fontSize(10)
      .fillColor("#4b5563")
      .text(
        `Exam Date: ${input.examDate}   |   Card Version: v${input.version}   |   Issued: ${input.issuedAt.toISOString()}`,
        48,
        132,
      );

    doc.moveTo(48, 150).lineTo(547, 150).strokeColor("#d1d5db").stroke();

    // Candidate details box (left) & QR verification box (right)
    doc.fillColor("#17243b").font("Helvetica-Bold").fontSize(11).text("CANDIDATE DETAILS", 48, 166);
    const leftRows: Array<[string, string]> = [
      ["Candidate Name", input.fullName],
      ...(input.applicationNumber
        ? ([["Application No.", input.applicationNumber]] as Array<[string, string]>)
        : []),
      ["Candidate ID", input.candidateId],
      ["Date of Birth", input.dateOfBirth],
      ["Accessibility", input.accessibilityNeeds],
      ["Admit Card ID", input.admitCardId],
    ];
    let y = 186;
    for (const [label, value] of leftRows) {
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#4b5563").text(`${label}:`, 48, y);
      doc.font("Helvetica").fontSize(9.5).fillColor("#111827").text(value, 148, y, { width: 170 });
      y += 20;
    }

    // Candidate Photo block (middle-right)
    doc.rect(325, 162, 72, 90).strokeColor("#cbd5e1").stroke();
    if (input.photoBuffer && input.photoBuffer.length > 0) {
      try {
        doc.image(input.photoBuffer, 329, 166, {
          fit: [64, 82],
          align: "center",
          valign: "center",
        });
      } catch {
        doc
          .font("Helvetica")
          .fontSize(7)
          .fillColor("#64748b")
          .text("PHOTO ON FILE", 329, 200, { width: 64, align: "center" });
      }
    } else {
      doc
        .font("Helvetica")
        .fontSize(7)
        .fillColor("#64748b")
        .text("CANDIDATE PHOTO", 329, 198, { width: 64, align: "center" });
    }

    // QR Code block on right
    doc.rect(405, 162, 142, 174).strokeColor("#cbd5e1").stroke();
    doc.image(qrBuffer, 416, 170, { width: 120, height: 120 });
    doc
      .font("Helvetica-Bold")
      .fontSize(8)
      .fillColor("#334155")
      .text("SCAN FOR LIVE VERIFICATION", 410, 296, { width: 132, align: "center" });
    doc
      .font("Helvetica")
      .fontSize(6.5)
      .fillColor("#64748b")
      .text(input.verificationToken, 410, 310, { width: 132, align: "center" });

    // Centre & Shift box
    y = 354;
    doc.rect(48, y, 499, 128).fillAndStroke("#f8fafc", "#cbd5e1");
    doc
      .fillColor("#17243b")
      .font("Helvetica-Bold")
      .fontSize(11)
      .text("ALLOCATED EXAMINATION CENTRE & SHIFT", 62, y + 12);

    const centreRows: Array<[string, string]> = [
      ["Centre Name", `${input.centreName} (${input.centreCode})`],
      ["Centre Address", input.centreAddress],
      ["Shift", `Shift ${input.shiftNumber} (${input.shiftCode})`],
      ["Exam Timing", `${input.shiftStartTime} – ${input.shiftEndTime}`],
    ];
    let cy = y + 34;
    for (const [label, value] of centreRows) {
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#4b5563").text(`${label}:`, 62, cy);
      doc.font("Helvetica").fontSize(9.5).fillColor("#111827").text(value, 162, cy, { width: 370 });
      cy += 22;
    }

    // Instructions
    y = 504;
    doc
      .fillColor("#17243b")
      .font("Helvetica-Bold")
      .fontSize(11)
      .text("IMPORTANT EXAMINATION INSTRUCTIONS", 48, y);

    const instructions = [
      "1. Report at the allocated examination centre at least 45 minutes prior to the shift start time.",
      "2. Carry a printed copy of this admit card along with an original government-issued photo ID.",
      "3. Mobile phones, smartwatches, calculators, and electronic devices are strictly prohibited.",
      "4. This admit card is valid only while current; replaced or withdrawn cards fail gate QR verification.",
      "5. Candidates with approved accessibility accommodations will be assisted at the centre helpdesk.",
    ];
    let iy = y + 20;
    doc.font("Helvetica").fontSize(9.5).fillColor("#334155");
    for (const line of instructions) {
      doc.text(line, 48, iy, { width: 499 });
      iy += 20;
    }

    // Footer
    doc.moveTo(48, 740).lineTo(547, 740).strokeColor("#e2e8f0").stroke();
    doc
      .font("Helvetica")
      .fontSize(8)
      .fillColor("#64748b")
      .text(
        `Verification Token: ${input.verificationToken} | Generated by ParikshaHub AdmitCardWorker`,
        48,
        750,
        { align: "center", width: 499 },
      );

    doc.end();
  });
}
