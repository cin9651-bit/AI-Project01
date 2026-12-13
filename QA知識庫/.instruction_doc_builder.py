# -*- coding: utf-8 -*-
"""共用的Word SOP文件建構模組：封面＋目錄(自動頁碼)＋章節大標/小標＋頁碼。論文格式僅指文字排版設定。
規則：條列一律用一般數字/文字編號，不可用①②③這類圈號符號。"""
from docx import Document
from docx.shared import Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

FONT_CN = "微軟正黑體"
FONT_EN = "Calibri"


def style_set_eastasia(style, font_name):
    rpr = style.element.get_or_add_rPr()
    rFonts = rpr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = OxmlElement('w:rFonts')
        rpr.append(rFonts)
    rFonts.set(qn('w:eastAsia'), font_name)


def set_font(run, size=12, bold=False, color=None, cn=FONT_CN, en=FONT_EN):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.name = en
    rpr = run._element.get_or_add_rPr()
    rFonts = rpr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = OxmlElement('w:rFonts')
        rpr.append(rFonts)
    rFonts.set(qn('w:eastAsia'), cn)
    if color:
        run.font.color.rgb = RGBColor(*color)


def add_page_number_field(paragraph):
    run = paragraph.add_run()
    fld1 = OxmlElement('w:fldChar'); fld1.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText'); instr.set(qn('xml:space'), 'preserve'); instr.text = 'PAGE'
    fld2 = OxmlElement('w:fldChar'); fld2.set(qn('w:fldCharType'), 'end')
    run._r.append(fld1); run._r.append(instr); run._r.append(fld2)


def add_toc_field(paragraph):
    run = paragraph.add_run()
    fld1 = OxmlElement('w:fldChar'); fld1.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText'); instr.set(qn('xml:space'), 'preserve')
    instr.text = 'TOC \\o "1-2" \\h \\z \\u'
    fld2 = OxmlElement('w:fldChar'); fld2.set(qn('w:fldCharType'), 'separate')
    run2 = paragraph.add_run("目錄需在Word中更新：全選(Ctrl+A) → 按 F9 → 或右鍵「更新功能變數」")
    fld3 = OxmlElement('w:fldChar'); fld3.set(qn('w:fldCharType'), 'end')
    run._r.append(fld1); run._r.append(instr); run._r.append(fld2)
    run2._r.append(fld3)


def build_document(title, subtitle, version, out_path, content, note_box=None):
    """
    content: list of (chapter_title, [(section_title, intro_or_None, bullets_or_None), ...])
      bullets: list of (lead_bold_text, rest_text) 或 None
      若某(section_title, intro, bullets)的intro是list of str，視為多段落內文
    note_box: 若提供，會在封面下方加一段醒目提示文字(例如資料待確認提醒)
    """
    doc = Document()

    normal = doc.styles['Normal']
    normal.font.size = Pt(12)
    normal.font.name = FONT_EN
    style_set_eastasia(normal, FONT_CN)
    normal.paragraph_format.line_spacing = 1.4
    normal.paragraph_format.space_after = Pt(6)

    h1 = doc.styles['Heading 1']
    h1.font.size = Pt(18)
    h1.font.bold = True
    h1.font.color.rgb = RGBColor(0x1F, 0x3A, 0x3D)
    style_set_eastasia(h1, FONT_CN)
    h1.paragraph_format.space_before = Pt(24)
    h1.paragraph_format.space_after = Pt(12)
    h1.paragraph_format.page_break_before = True

    h2 = doc.styles['Heading 2']
    h2.font.size = Pt(14)
    h2.font.bold = True
    h2.font.color.rgb = RGBColor(0x2E, 0x5C, 0x63)
    style_set_eastasia(h2, FONT_CN)
    h2.paragraph_format.space_before = Pt(14)
    h2.paragraph_format.space_after = Pt(8)

    try:
        lb = doc.styles['List Bullet']
        lb.font.size = Pt(12)
        style_set_eastasia(lb, FONT_CN)
        lb.paragraph_format.space_after = Pt(6)
        lb.paragraph_format.line_spacing = 1.35
    except KeyError:
        pass
    try:
        ln = doc.styles['List Number']
        ln.font.size = Pt(12)
        style_set_eastasia(ln, FONT_CN)
        ln.paragraph_format.space_after = Pt(6)
        ln.paragraph_format.line_spacing = 1.35
    except KeyError:
        pass

    def para(text, size=12, bold=False, align=None, space_after=8, color=None):
        p = doc.add_paragraph()
        if align:
            p.alignment = align
        p.paragraph_format.space_after = Pt(space_after)
        p.paragraph_format.line_spacing = 1.4
        r = p.add_run(text)
        set_font(r, size=size, bold=bold, color=color)
        return p

    def heading1(text):
        p = doc.add_heading(level=1)
        r = p.add_run(text)
        set_font(r, size=18, bold=True, color=(0x1F, 0x3A, 0x3D))
        return p

    def heading2(text):
        p = doc.add_heading(level=2)
        r = p.add_run(text)
        set_font(r, size=14, bold=True, color=(0x2E, 0x5C, 0x63))
        return p

    def bullet(text_parts, style='List Bullet'):
        p = doc.add_paragraph(style=style)
        for text, bold in text_parts:
            r = p.add_run(text)
            set_font(r, size=12, bold=bold)
        return p

    # ---- 封面 ----
    for _ in range(6):
        doc.add_paragraph()
    para(title, size=32, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=6)
    para(subtitle, size=18, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=6)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(10)
    r = p.add_run(version)
    set_font(r, size=16, bold=True, color=(0x8A, 0x6D, 0x3A))
    if note_box:
        for _ in range(3):
            doc.add_paragraph()
        para(note_box, size=11, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER,
             space_after=2, color=(0xB0, 0x3A, 0x2E))
        gap = 7
    else:
        gap = 10
    for _ in range(gap):
        doc.add_paragraph()
    para("神雲科技股份有限公司 MiTAC Computing Technology Corp.", size=13, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=2)
    para("PMP 部門", size=13, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=2)
    para("2026 年 9 月", size=13, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=2)

    # ---- 分節 ----
    sec1 = doc.sections[0]
    sec1.different_first_page_header_footer = True

    new_sec = doc.add_section(WD_SECTION.NEW_PAGE)
    new_sec.different_first_page_header_footer = False
    footer = new_sec.footer
    footer.is_linked_to_previous = False
    fp = footer.paragraphs[0] if footer.paragraphs else footer.add_paragraph()
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_page_number_field(fp)
    for run in fp.runs:
        set_font(run, size=10)

    # ---- 目錄 ----
    para("目　錄", size=20, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=18)
    toc_p = doc.add_paragraph()
    add_toc_field(toc_p)
    for r in toc_p.runs:
        set_font(r, size=11)

    # ---- 內文 ----
    new_sec2 = doc.add_section(WD_SECTION.NEW_PAGE)
    new_sec2.different_first_page_header_footer = False
    footer2 = new_sec2.footer
    footer2.is_linked_to_previous = True

    for chap_title, sections in content:
        heading1(chap_title)
        for sec_title, intro, bullets in sections:
            heading2(sec_title)
            if intro:
                if isinstance(intro, list):
                    for line in intro:
                        para(line)
                else:
                    para(intro)
            if bullets:
                for lead, rest in bullets:
                    bullet([(lead, True), (rest, False)])

    doc.save(out_path)
    return out_path
