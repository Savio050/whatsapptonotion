import { VercelRequest, VercelResponse } from '@vercel/node';
import { Client } from '@notionhq/client';
import { GoogleGenerativeAI } from '@google/generative-ai';
import axios from 'axios';

const notion = new Client({ auth: process.env.NOTION_KEY });
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Validação do Webhook (GET) para a Meta
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).end();
  }

  // Recebimento de Mensagem (POST)
  if (req.method === 'POST') {
    try {
      const message = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
      if (!message || message.type !== 'text') return res.status(200).end();

      const senderId = message.from;
      const text = message.text.body;

      // Filtro de Segurança
      if (process.env.ALLOWED_SENDER_ID && senderId !== process.env.ALLOWED_SENDER_ID) {
        return res.status(200).end();
      }

      // 1. Cérebro: Gemini Roteador
      const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
      const prompt = `Atue como gestor da T3 Studio. Analise a mensagem e decida qual banco de dados usar.
      "tarefas": Para gestão geral (ex: reuniões, posts, avisos).
      "aprovacao": Para esteira de produção de vídeos e roteiros.

      Mensagem: "${text}"

      Retorne APENAS um JSON no formato:
      {
        "db": "tarefas" | "aprovacao",
        "data": {
          // Se db for tarefas:
          "nome": "título", "status": "Pendente"|"Concluído", "resp": "savio"|"Matheus", "cliente": "string", "data": "ISO Date"
          // Se db for aprovacao:
          "roteiro": "título", "cat": "Vídeo de Autoridade"|"video de IA"|"Vídeo de Imóvel", "resp": "Sávio"|"Matheus", "estRoteiro": "Concluído"|"Aprovado"|"Não iniciada", "estado": "Concluído"|"não iniciado"|"Em Produção", "cliente": "string"
        }
      }`;

      const result = await model.generateContent(prompt);
      const ai = JSON.parse(result.response.text().replace(/```json|```/g, ''));

      let notionUrl = '';

      // 2. Execução no Notion
      if (ai.db === 'tarefas') {
        const response = await notion.pages.create({
          parent: { database_id: process.env.NOTION_DB_TAREFAS_ID! },
          properties: {
            'Name': { title: [{ text: { content: ai.data.nome } }] },
            'Status': { select: { name: ai.data.status || 'Pendente' } },
            ...(ai.data.resp && { 'Responsável': { select: { name: ai.data.resp } } }),
            ...(ai.data.cliente && { 'Cliente': { select: { name: ai.data.cliente } } }),
            ...(ai.data.data && { 'Data': { date: { start: ai.data.data } } })
          }
        });
        notionUrl = (response as any).url;
      } else {
        const response = await notion.pages.create({
          parent: { database_id: process.env.NOTION_DB_APROVACAO_ID! },
          properties: {
            'Roteiro': { title: [{ text: { content: ai.data.roteiro } }] },
            ...(ai.data.cat && { 'Categoria': { select: { name: ai.data.cat } } }),
            ...(ai.data.resp && { 'responsável': { select: { name: ai.data.resp } } }),
            ...(ai.data.estRoteiro && { 'EstadoRoteiro': { select: { name: ai.data.estRoteiro } } }),
            ...(ai.data.estado && { 'Estado': { select: { name: ai.data.estado } } }),
            ...(ai.data.cliente && { 'Cliente': { select: { name: ai.data.cliente } } })
          }
        });
        notionUrl = (response as any).url;
      }

      // 3. Resposta no WhatsApp
      await axios.post(`https://graph.facebook.com/v18.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
        messaging_product: "whatsapp",
        to: senderId,
        text: { body: `📌 *T3 Studio Log*\nBase: ${ai.db}\nStatus: Registrado com sucesso.\n🔗 ${notionUrl}` }
      }, {
        headers: { 'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}` }
      });

      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error(e);
      return res.status(200).end();
    }
  }
}