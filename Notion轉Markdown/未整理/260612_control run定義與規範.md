# 260612_control run定義與規範

<details>
<summary>Linda信要求</summary>

  Dears

  需要你們從現在開始，只要是NPI & Control run SKU’s shipment (FF & GG sheet) 都需要有FAI report, 才可以被安排出貨。Thank you.

</details>

<details>
<summary>Jessica信說明</summary>

  Hi Chinlung,關於 Control Run 是否需提供 FAI，說明如下：

  1. Control 零件超過 5 件，需建立新 BOM 進行控管

  → 因建立新 BOM 即為新 SKU，Build 需依 NPI 流程執行，因此需提供 FAI。

  1. Control 零件在 5 件以內，以既有 BOM 搭配 Control Run Table 進行控管

  → OTS 等內部專案原則上可採 Control Run FAI，針對變更點進行確認即可。

  → 客戶專案（如 Hyve）則需由雙方 Q確認是否需提供 FAI，以及是否接受 Control Run FAI 格式。

  以 Hotdog 專案為例，目前 NPI 階段所有 Control Run 均採建立新 BOM 方式進行控管。

  且客戶於 Pre-build Meeting 中已要求所有 Build 皆需提供 FAI Report，當時 Q亦無異議。

  因此目前 Hotdog 所有 Control Run Build 均需依客戶要求提供 FAI Report。

  若後續希望建立 Control Run 的標準化作法，建議可再依專案類型及客戶要求進一步討論與定義，謝謝。

  Best regards,Jessica Li

</details>

<details>
<summary>Control Run 管制</summary>

  1. PMP 開會, Control Run目的、範圍、可投機種、數量、注意事項,同時收集各單位意見,由OPS PM做成會議記錄,提供 Control Run 的比對表與對應專用編碼管制, 針對試產與特殊 Control Run 物料,從進料到產線,能有隔離機制,避免在線上與常規量產物料/PCBA混料.

  2. QE利用SFCS系統的 機制鎖定機制Control Run 的料號在檢測時必須 刷入新料號才能過關或是QE 做確認.

  3. SMT/手插 階段：Control Run 上線時, 物料組 (前段是蘭芬, 後段是葉子) 需要用比對表檢查物料, 目前也啟動 IPQC 進行現場條碼刷碼一對一雙重核對.

  4. Control run FAI（差異化首件檢查）

  做法：如果 Control Run 只是變更單一零件（如更換2nd source供應商的物料）, QE 不全面檢驗 PCBA/伺服器的幾千顆LCR零件,而是只針對變更點進行專項首件確認.僅確認新料的料號P/N、外觀、Polarity、標籤內容與PCB絲印.

</details>

<details>
<summary>Control Run類別</summary>

  <details>
  <summary>現貨廠商來料（spot market)</summary>

    <details>
    <summary>解釋</summary>

      別人多餘的料, 可能

      1. **可能有零件腳氧化的風險**

      2. **零件可能已經過了保固期**。

    </details>

    <details>
    <summary>發起人</summary>

      現貨來料control run跟sus-PM無關 

      QE/IQC發起

      Pmc追

      control run完後QE/IQC確認能不能用

    </details>

    <details>
    <summary>原因</summary>

      Npi主要目的是看功能或成本

      Mp是沒貨或dead code有問題

      就買現貨

      原因：1. date code 過期

      進料過久, DATE CODE過期, 有安全疑慮
IQC判斷進CONTORL RUN

      當下買不到同製造商同供應商, 只能買同製造商不同供應商

    </details>

    <details>
    <summary>開會</summary>

      不用開會
只有針對現貨來料不需要開會, 因為買現貨只能買QVL

    </details>

    <details>
    <summary>費用掛帳</summary>

      現貨修不好就應該直接掛工廠帳，請PMC通知OFD 此工單有報廢多少片要下修就好
但這前提是要確認清楚這個修不好原因不是因為現貨才能這樣做
如果是現貨導致的問題則需要由QE, IQC介入確認處理

    </details>

  </details>

  <details>
  <summary>second source（2nd source）</summary>

    <details>
    <summary>發起人</summary>

      BU端發起, NPI對PL, MP對SUS PM
MP 由sus-PM發起, 除非PL說沒有sus-PM
要找second source不在QVL裡

    </details>

    <details>
    <summary>原因</summary>

      原因：1.料況差, 2.拉貨交期長,3.不賣少量貨,4.物料要EOL

      此產品沒使用過, 問題多, 需確認測試有沒有Fail, 看FAI
需經過RD驗證, 才能建BOM
Control run 很多目的是成本
物料一樣，差別在於MAKER CODE

    </details>

    <details>
    <summary>開會</summary>

      需要開會

      - 結論: 2nd source CR燒錄料若沒建在BOM裡 HOU就不生產

      - 若燒錄料有sub PN: 板子打完 à 通知PJC領板的信要帶到Gini à 板子一旦離開HOU BOM就先做廢 (料號phase out/須註明原因 讓工單開不起來) à直到被驗證OKàBOM才可以被打開 (PN reopen)

    </details>

    <details>
    <summary>五件以上</summary>

      <details>
      <summary>BOM</summary>

        建立新 BOM 進行控管

      </details>

      <details>
      <summary>FAI</summary>

        要FAI

      </details>

    </details>

    <details>
    <summary>五件以內</summary>

      <details>
      <summary>BOM</summary>

        既有 BOM 搭配 Control Run Table

      </details>

      <details>
      <summary>FAI</summary>

        <details>
        <summary>OTS</summary>

          OTS 等內部專案原則上可採 Control Run FAI，針對變更點進行確認即可。

        </details>

        <details>
        <summary>客戶專案</summary>

          客戶專案（如 Hyve）則需由雙方 Q確認是否需提供 FAI，以及是否接受 Control Run FAI 格式。

          <details>
          <summary>範例</summary>

            以 Hotdog 專案為例，目前 NPI 階段所有 Control Run 均採建立新 BOM 方式進行控管。

            且客戶於 Pre-build Meeting 中已要求所有 Build 皆需提供 FAI Report，當時 Q亦無異議。

            因此目前 Hotdog 所有 Control Run Build 均需依客戶要求提供 FAI Report。

          </details>

        </details>

      </details>

    </details>

  </details>



</details>


