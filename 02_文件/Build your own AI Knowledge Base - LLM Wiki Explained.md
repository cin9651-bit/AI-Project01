# Build your own AI Knowledge Base - LLM Wiki Explained

| 項目 | 內容 |
|---|---|
| 頻道 | mh_shortly |
| 發布日期 | 2026-04-12 |
| 時長 | 09:06 |
| 觀看次數 | 206,509 |
| 網址 | https://www.youtube.com/watch?v=it8v6GNxBDI |

## 重點摘要

1. 可以將原始筆記、檔案或文章轉化為組織良好的知識庫，稱為LLM Wiki。
2. 良好的研究人員不會重新閱讀每篇文獻，只是在自己的頭腦或筆記本中建立一個知識庫，並將新資源整合到已經有的知識庫中。
3. LLM Wiki是一個使用AI維護的個人知識庫，可以回答問題、查詢已儲存資料，以及進行健康檢查來確保系統的可靠性。
4. 建立LLM Wiki需要建立兩個資料夾和一個配置檔案，後者包含了資料夾結構、 wiki 規則等資訊。
5. 可以使用多種AI工具來建立和維護LLM Wiki，包括雲端服務或自行安裝的模型。
6. LLM Wiki的優勢包括明確性（可以清楚看到AI已知與未知的資訊）、擁有權（資料存放在自己的電腦上）、檔案格式簡單（使用Markdown檔案）和可攜帶性（任何工具都可以讀取它）。
7. 使用LLM Wiki的好處包括減少重複工作、提高查詢效率、維護知識庫的清晰與完整性，且不需要雲端服務或其他額外設施。

## 逐字稿

**[00:00]** In this video, I will show you how to turn your raw notes, documents or papers into well-organized

**[00:07]** knowledge base called LLM Wiki.

**[00:11]** And first, let's think about how good researchers work.

**[00:15]** They don't reread every paper from scratch before answering a question.

**[00:20]** Over time, they build up a knowledge base – in a notebook, in their head or both – with

**[00:26]** summaries, cross-references and connections, and everything organized so that each piece

**[00:32]** of knowledge has its place, and that place makes it easier to understand.

**[00:38]** And a new source doesn't just pile on top of the others.

**[00:42]** It gets added in a way that connects it to what's already there, including noting where

**[00:48]** it challenges or updates something believed before.

**[00:53]** Now imagine your AI could do the same.

**[00:57]** Not just answer questions, but maintain a living, growing knowledge base that compounds

**[01:03]** everything you've feeded.

**[01:05]** And that's not a hypothetical thing.

**[01:08]** Someone actually built it and it's called LLM Wiki.

**[01:20]** In this video we will answer three questions.

**[01:24]** What is LNWiki?

**[01:26]** How can you use it?

**[01:28]** And why would you use it instead of existing AI tools?

**[01:34]** This idea was published on April 2nd, 2026 by Andrei Karpaty, former director of AI at

**[01:41]** Tesla and part of the founding team at OpenAI.

**[01:46]** In a single post that gathered over 54,000 likes, he described a pattern that's surprisingly

**[01:52]** simple.

**[01:55]** Instead of asking your AI to search through raw documents every time you have a question,

**[02:00]** you let it compile those documents into a structured interlinked wiki once and then

**[02:06]** keep it current as the new sources arrive.

**[02:10]** The result is a personal knowledge base that grows richer over time.

**[02:15]** Not a chatbot that resets every session, a persistent wiki built and maintained entirely

**[02:21]** by AI.

**[02:24]** And the setup is very simple.

**[02:26]** Two folders and one configuration file.

**[02:29]** A raw folder holds your source material, articles, PDFs, screenshots, notes.

**[02:37]** The AI reads them but never modifies them.

**[02:41]** The AI writes and maintains the organized knowledge base.

**[02:47]** And the configuration file can be called schema-md.

**[02:52]** It ties it all together.

**[02:54]** It tells AI what the knowledge base is about, how to structure it, and what rules to follow.

**[03:01]** And many practitioners call the schema file the most important piece.

**[03:06]** Then you have to open an AI-agentic tool, point it at your folder and tell it something

**[03:12]** like read the schema in SchemaMD, process everything in row, create an indexMD, then

**[03:20]** one wiki page per topic, link related topics.

**[03:24]** Then step away.

**[03:26]** When it's done, you will have a wiki full of organized interlinked knowledge, connections

**[03:32]** you didn't notice and summaries of things you've forgotten.

**[03:38]** Optionally, you can also create Outputs folder, which stores reports and answers generated

**[03:44]** from the wiki.

**[03:47]** The system runs on three operations.

**[03:51]** In Jest, you drop a new source into RAW, and the AI reads it, creates or updates wiki

**[03:57]** pages, adds cross-references and flags contradictions.

**[04:02]** You ask a question against the compiled wiki and the AI synthesizes an answer from

**[04:09]** pre-organized knowledge.

**[04:12]** And a monthly health check where the AI catches contradictions, stake claims and gaps.

**[04:19]** This is the step that keeps the system trustworthy over time.

**[04:25]** In fact, to prepare for this video, I built an LLM wiki about LLM wiki itself, gathered

**[04:32]** Carpatty's posts, his original idea file and various articles about this concept and

**[04:38]** let the AI compile it all into a structured wiki.

**[04:43]** Here is how it looks.

**[04:45]** This is the index file listing every topic in the wiki.

**[04:51]** This is a fragment of RAG vs LLM wiki page.

**[04:58]** And here is a graph showing the connections between wiki pages.

**[05:04]** As I already mentioned RAG vs LLM wiki comparison, let's try to answer a question of why not

**[05:11]** just use RAG.

**[05:14]** RAG stands for Retrieval Augmented Generation and works by chunking your documents, embedding

**[05:20]** them in a vector store and retrieving the most relevant fragments at query time.

**[05:27]** I already made a separate video about RAC and it will display at the end of current

**[05:32]** video.

**[05:33]** So, RAC is very useful, but nothing accumulates here.

**[05:39]** With every question, the AI reassembles the answer from scratch.

**[05:44]** With LLMWiki, knowledge is processed once.

**[05:47]** Post references and summaries are already compiled.

**[05:51]** You don't need a vector database or a beddings pipeline.

**[05:55]** It's just markdown files.

**[05:58]** The wiki is also transparent.

**[06:00]** You can browse it, verify it and edit it.

**[06:04]** And it's portable.

**[06:06]** Any tool can read it and any AI model can work with it.

**[06:11]** To be fair, LLM wiki isn't a replacement for RAC in every scenario.

**[06:16]** If you are working with thousands of documents, need real-time data or want to query a large

**[06:22]** corpus without curating it, Rack with proper infrastructure is still the better tool.

**[06:29]** LLMWiki works best at personal scale, roughly up to 100 or maybe 200 sources.

**[06:39]** And Carpati highlighted four advantages of this approach.

**[06:43]** Explicit – you can see exactly what the AI knows and doesn't know.

**[06:49]** Yours – the data lives on your computer, not in a provider's cloud.

**[06:55]** File over app – it's just markdown files, not logged into any platform.

**[07:01]** And bring your own AI.

**[07:03]** You can use cloud, GPT, an open source model, or switch anytime.

**[07:10]** The data and the AI models are completely decoupled.

**[07:15]** If you are finding this useful, a like and subscribe really helps and keeps you in the

**[07:20]** loop for more.

**[07:23]** So getting started takes about 30 minutes.

**[07:28]** Create two folders or three if you want an outputs folder too.

**[07:33]** Dump your sources into row folder, articles, notes, PDFs.

**[07:39]** organize them. That's the AI's job. Write a simple schema.md file that describes your topic,

**[07:47]** the folder structure, a few wiki rules and your focus areas. There are many templates available.

**[07:55]** And finally, you open an AI-Agentic tool, point it at your folder and tell it to follow schema rules

**[08:02]** to create your own wiki.

**[08:06]** People are already using this for deep research across dozens of papers,

**[08:11]** for content creation pipelines, for tracking a book series with linked

**[08:16]** character and theme pages, and even for building a personal

**[08:21]** Wikipedia from notes and messages, turning someone's entire life memory

**[08:27]** into a structured, searchable wiki.

**[08:31]** The LLM wiki concept is still very young and constantly evolving.

**[08:36]** New tools and modifications are appearing every day.

**[08:40]** I'm curious, have you already tried building something like this?

**[08:45]** Maybe you have tricks, tips or a completely different take on it?

**[08:50]** I'd love to hear about it in the comments.

**[08:53]** That kind of conversation is exactly what makes ideas like this better and better.

**[08:59]** Thank you for watching.

---
*本機語音辨識產生,可能有誤植,涉及專有名詞/數字建議對照原片確認。*