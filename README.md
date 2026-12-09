# Treinador de violão

## Iniciar no Windows

Requer Node.js 18 ou superior. No terminal, dentro desta pasta, instale as dependências e inicie o servidor:

```powershell
npm install
npm start
```

Abra `http://127.0.0.1:8765` no navegador e mantenha o terminal aberto.
Se estiver no terminal da raiz do projeto, também pode iniciar com `npm --prefix converso start`.

## Isolar só o violão

1. Abra o arquivo `.env` que já está nesta pasta. Se ele não existir, copie `.env.example` para `.env`.
2. Defina `FAL_KEY` com uma chave fal.ai válida.
3. Reinicie o servidor com `npm start`.
4. Carregue um arquivo de áudio/vídeo e escolha **Isolar só o violão**.

O servidor Node usa `fal-ai/demucs` com o modelo `htdemucs_6s`, que disponibiliza a faixa de guitarra. O arquivo é enviado à fal.ai para processamento. A primeira separação pode levar alguns minutos. A chave fica apenas no servidor e `.env` está ignorado pelo Git; nunca coloque a chave no HTML ou no JavaScript do navegador.

O endpoint aceita arquivos de até 100 MB nos formatos de áudio/vídeo comuns. Links remotos podem falhar se a origem bloquear o navegador ou não permitir CORS; prefira selecionar um arquivo local.
