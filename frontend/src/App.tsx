import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPublicClient, createWalletClient, custom, http, parseAbi, formatEther, isAddress, zeroAddress, type Address, type EIP1193Provider } from 'viem';
import { hardhat } from 'viem/chains';

const abi = parseAbi([
  'function eventCount() view returns (uint256)',
  'function ticketCount() view returns (uint256)',
  'function events(uint256) view returns (string name, uint256 capacity, uint256 issued)',
  'function sales(uint256) view returns (address organizer, uint256 price, uint256 startsAt, uint256 endsAt, uint256 escrow, bool cancelled, bool settled)',
  'function tickets(uint256) view returns (uint256 eventId, address owner, bool used)',
  'function ownershipVersion(uint256) view returns (uint256)',
  'function refunded(uint256) view returns (bool)',
  'function hasTicket(uint256,address) view returns (bool)',
  'function paused() view returns (bool)',
  'function reserveTicket(uint256) returns (uint256)',
  'function buyTicket(uint256) payable returns (uint256)',
]);
const rpc = 'http://127.0.0.1:8545';
const publicClient = createPublicClient({chain: hardhat, transport: http(rpc)});
const configured = import.meta.env.VITE_CONTRACT_ADDRESS || '';
const address: Address | undefined = isAddress(configured) && configured !== zeroAddress ? configured : undefined;
const provider = () => (window as Window & {ethereum?: EIP1193Provider}).ethereum;
type EventData = { id: bigint; name: string; capacity: bigint; issued: bigint; price: bigint; start: bigint; end: bigint; cancelled: boolean; settled: boolean };
type TicketData = {id: bigint; eventId: bigint; used: boolean; version: bigint; refunded: boolean};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0];
const short = (a: string) => `${a.slice(0,6)}…${a.slice(-4)}`;
const priceLabel = (p: bigint) => p === 0n ? 'Free' : `${formatEther(p)} test ETH`;
const dateLabel = (t: bigint) => t ? new Date(Number(t)*1000).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}) : 'Schedule not set';
function category(name: string) { return /tech|blockchain|summit/i.test(name) ? 'Technology' : /festival/i.test(name) ? 'Festival' : /live|music|concert/i.test(name) ? 'Music' : 'Event'; }
const artwork: Record<string,string> = {Music:'music',Technology:'technology',Festival:'festival',Event:'music'};
function Art({name}:{name:string}) {const cat=category(name);return <div className="art"><img src={`/brand/${artwork[cat]}.webp`} alt="" loading="lazy"/></div>}
function Icon({name}:{name:string}) {const paths:Record<string,ReactNode>={ticket:<><path d="M3 8l14-5 4 5a3 3 0 0 0 0 5l-14 7-4-5a3 3 0 0 0 0-7Z"/><path d="m13 7 3 7" strokeDasharray="2 2"/></>,swap:<><path d="M3 7h17l-4-4m4 14H3l4 4M20 7l-4 4M3 17l4-4"/></>,shield:<><path d="M12 2 3 6v6c0 5 5 9 9 10 4-1 9-5 9-10V6z"/><path d="m8 12 3 3 5-6"/></>,scan:<><path d="M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6M7 12h10"/></>,wallet:<><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M21 10h-6a2 2 0 0 0 0 4h6"/></>,calendar:<><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/></>,lock:<><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></>,blocks:<><path d="m12 2 5 3v6l-5 3-5-3V5zM7 11l-5 3v6l5 3 5-3v-6m5-3 5 3v6l-5 3-5-3"/></>};return <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]||paths.shield}</svg>}
const benefits=[{icon:'ticket',title:'Authentic tickets',text:'On-chain ownership you can verify.'},{icon:'swap',title:'Secure resale',text:'Face-value resale supported by the contract.'},{icon:'shield',title:'Refund protection',text:'Escrow and eligible cancellation refunds.'},{icon:'scan',title:'Anti-fraud check-in',text:'Signed, single-use entry proofs.'}];
const previews=[{name:'Casablanca Live',price:'0.01 test ETH'},{name:'Tech Summit',price:'Free'},{name:'Marrakech Festival',price:'0.02 test ETH'}];

export default function App(){
  const [account,setAccount]=useState<Address>(); const [events,setEvents]=useState<EventData[]>([]); const [tickets,setTickets]=useState<TicketData[]>([]);
  const [paused,setPaused]=useState(false); const [networkOK,setNetworkOK]=useState(false); const [now,setNow]=useState(0n); const [busy,setBusy]=useState(false); const [loading,setLoading]=useState(false);
  const [message,setMessage]=useState(''); const [error,setError]=useState(''); const [page,setPage]=useState<'home'|'events'|'tickets'|'marketplace'|'security'|'organizer'>('home'); const [search,setSearch]=useState(''); const [filter,setFilter]=useState('All'); const [selected,setSelected]=useState<EventData>();
  const [truncated,setTruncated]=useState(false);
  const refresh=useCallback(async(owner?: Address)=>{
    if(!address){setError('Contract address is missing. Run the local deployment script and restart Vite.');return;}
    setLoading(true); setError('');
    try {
      if(await publicClient.getChainId()!==hardhat.id) throw new Error('Local RPC chain ID is not 31337.');
      const code=await publicClient.getBytecode({address}); if(!code || code==='0x') throw new Error('Contract not deployed. Run the local deployment script again.');
      const [count,stop,block]=await Promise.all([publicClient.readContract({address,abi,functionName:'eventCount'}),publicClient.readContract({address,abi,functionName:'paused'}),publicClient.getBlock()]);
      const limit=Math.min(Number(count),100);
      const rows=await Promise.all(Array.from({length:limit},async(_,i)=>{const id=BigInt(i+1); const [e,s]=await Promise.all([publicClient.readContract({address,abi,functionName:'events',args:[id]}),publicClient.readContract({address,abi,functionName:'sales',args:[id]})]);return {id,name:e[0],capacity:e[1],issued:e[2],price:s[1],start:s[2],end:s[3],cancelled:s[5],settled:s[6]};}));
      setEvents(rows);setPaused(stop);setNow(block.timestamp);setNetworkOK(true);
      let limited=count>100n;
      if(owner){const countT=await publicClient.readContract({address,abi,functionName:'ticketCount'}); limited ||= countT>100n; const total=Math.min(Number(countT),100); const owned=await Promise.all(Array.from({length:total},async(_,i)=>{const id=BigInt(i+1);const t=await publicClient.readContract({address,abi,functionName:'tickets',args:[id]});if(t[1].toLowerCase()!==owner.toLowerCase())return undefined;const [version,refunded]=await Promise.all([publicClient.readContract({address,abi,functionName:'ownershipVersion',args:[id]}),publicClient.readContract({address,abi,functionName:'refunded',args:[id]})]);return {id,eventId:t[0],used:t[2],version,refunded};}));setTickets(owned.filter((t):t is TicketData=>!!t));}else setTickets([]);
      setTruncated(limited);
    }catch(e){setNetworkOK(false);setEvents([]);setTickets([]);setError(errText(e));}finally{setLoading(false);}
  },[]);
  useEffect(()=>{void refresh(account);},[account,refresh]);
  useEffect(()=>{const p=provider(); if(!p)return;const update=(a: string[])=>{setAccount(a[0] && isAddress(a[0])?a[0]:undefined);setSelected(undefined);setMessage('');}; const changed=()=>{setAccount(undefined);setSelected(undefined);setMessage('Network changed. Connect wallet again.');};p.on('accountsChanged',update);p.on('chainChanged',changed);return()=>{p.removeListener('accountsChanged',update);p.removeListener('chainChanged',changed);};},[]);
  
async function connect() {
  setError('');
  setMessage('');

  try {
    const p = provider();

    if (!p) {
      throw new Error('Please install MetaMask.');
    }

    await p.request({
      method: 'eth_requestAccounts'
    });

    const chain = await p.request({
      method: 'eth_chainId'
    });

    if (Number(chain) !== 31337) {
      try {
        await p.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: '0x7a69' }]
        });
      } catch (e) {
        if ((e as { code?: number }).code !== 4902) {
          throw e;
        }

        await p.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: '0x7a69',
            chainName: 'Hardhat Local',
            rpcUrls: ['http://127.0.0.1:8545'],
            nativeCurrency: {
              name: 'Ether',
              symbol: 'ETH',
              decimals: 18
            }
          }]
        });

        await p.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: '0x7a69' }]
        });
      }
    }

    const currentChain = await p.request({
      method: 'eth_chainId'
    });

    if (Number(currentChain) !== 31337) {
      throw new Error('Wrong blockchain network.');
    }

    const accounts = await p.request({
      method: 'eth_accounts'
    }) as string[];

    if (!accounts[0] || !isAddress(accounts[0])) {
      throw new Error('No wallet account selected.');
    }

    setAccount(accounts[0]);
    setMessage('Wallet connected to Hardhat Local!');

  } catch (e) {
    setError(errText(e));
  }
}


  async function buy(e:EventData){if(!address||!account||busy||!networkOK)return;setBusy(true);setError('');setMessage('Confirm the transaction in your test wallet.');try{const p=provider();if(!p)throw new Error('Wallet disconnected.');const wallet=createWalletClient({account,chain:hardhat,transport:custom(p)});if(await wallet.getChainId()!==hardhat.id)throw new Error('Wrong wallet network.');const request=e.price===0n?await publicClient.simulateContract({account,address,abi,functionName:'reserveTicket',args:[e.id]}):await publicClient.simulateContract({account,address,abi,functionName:'buyTicket',args:[e.id],value:e.price});const hash=await wallet.writeContract(request.request);setMessage('Transaction submitted. Waiting for confirmation…');const receipt=await publicClient.waitForTransactionReceipt({hash});if(receipt.status!=='success')throw new Error('Transaction reverted.');setSelected(undefined);setPage('tickets');setMessage(`Ticket confirmed on the local blockchain. Transaction: ${short(hash)}`);await refresh(account);}catch(e){setError(errText(e));setMessage('');}finally{setBusy(false);}}
  const visible=events.filter(e=>e.name.toLowerCase().includes(search.toLowerCase())&&(filter==='All'||category(e.name)===filter));
  const status=(e:EventData)=>paused?'Paused':e.cancelled?'Cancelled':e.issued>=e.capacity?'Sold out':e.start>0n&&now>=e.start?'Sales closed':'Available';
  function navigate(next:typeof page){setPage(next);window.scrollTo({top:0,behavior:'smooth'});}
  function explore(){setPage('events');window.scrollTo({top:0,behavior:'smooth'});}
  const tabs=[['home','Home'],['events','Events'],['marketplace','Marketplace'],['tickets','My Tickets'],['security','Security'],['organizer','Organizer']] as const;
  return <><header className="top"><a className="brand" href="#home" onClick={e=>{e.preventDefault();navigate('home')}}><img className="logo" src="/brand/logo.webp" alt=""/><span>SecureTicket <b>X</b></span></a><nav aria-label="Main navigation">{tabs.map(([id,label])=><button key={id} aria-current={page===id?'page':undefined} className={page===id?'active':''} onClick={()=>navigate(id)}>{label}</button>)}</nav><button className="wallet" onClick={connect}><Icon name="wallet"/>{account?short(account):'Connect Wallet'}</button></header><main>
    <div className="network"><span className={networkOK?'dot good':'dot'}/>{networkOK?'Local blockchain connected':'Local blockchain not connected'}<span className="testnet">TEST MODE · NO REAL MONEY</span><button disabled={loading||busy} onClick={()=>void refresh(account)}>{loading?'Loading…':'↻ Refresh'}</button></div>
    {error&&<div className="notice error" role="alert">{error}</div>}{message&&<div className="notice" role="status">{message}</div>}{truncated&&<p className="notice">Prototype displays the first 100 events and tickets only.</p>}
    {(page==='home'||page==='events')&&<>
      {page==='home'&&<><section className="hero" id="home"><div className="mascot"><img src="/brand/mascot.webp" alt="SecureTicket X anti-fraud mascot"/></div><div className="hero-copy"><div className="eyebrow">BLOCKCHAIN-SECURED EVENT ACCESS</div><h1>Buy. Attend.<br/>Without <em>Scams.</em></h1><p>Authentic tickets, protected payments and secure ownership. Focus on the experience, not the fraud.</p><div className="hero-actions"><button className="primary" onClick={explore}><Icon name="calendar"/> Explore Events <span aria-hidden="true">→</span></button><button className="secondary" onClick={()=>navigate('security')}>How It Works</button></div><div className="hero-proof"><span><Icon name="shield"/> On-chain proof</span><span><Icon name="lock"/> Protected payments</span></div></div><div className="hero-art"><img src="/brand/phone.webp" alt="Illustrative digital ticket on a phone"/><span>DESIGN PREVIEW · NOT AN ENTRY QR</span></div></section><section className="trust" aria-label="Platform features">{benefits.map(b=><div key={b.title}><span className={'feature-icon '+b.icon}><Icon name={b.icon}/></span><div><strong>{b.title}</strong><small>{b.text}</small></div></div>)}</section></>}
      <section id="explore"><div className="section-title"><div><div className="eyebrow">FIND YOUR NEXT EXPERIENCE</div><h2>{page==='home'?'Featured Events':'Explore Events'}</h2></div><input type="search" aria-label="Search events" placeholder="Search events…" value={search} onChange={e=>setSearch(e.target.value)}/></div><div className="filters">{['All','Music','Technology','Festival','Event'].map(f=><button key={f} aria-pressed={filter===f} className={filter===f?'active':''} onClick={()=>setFilter(f)}>{f}</button>)}{page==='home'&&<button className="view-all" onClick={explore}>View all events →</button>}</div>
      <div className="cards">{visible.map(e=><article className="card" key={String(e.id)}><Art name={e.name}/><div className="card-body"><div className="meta"><span>{category(e.name)}</span><span className={status(e)==='Available'?'available':''}>{status(e)}</span></div><h3>{e.name}</h3><p className="event-date"><Icon name="calendar"/>{dateLabel(e.start)}</p><div className="availability"><span>{String(e.capacity-e.issued)} available</span><span>#{String(e.id)}</span></div><div className="bar"><i style={{width:`${e.capacity>0n?Number(e.issued*100n/e.capacity):0}%`}}/></div><div className="card-bottom"><strong>{priceLabel(e.price)}</strong><button className="primary" disabled={status(e)!=='Available'||busy||!networkOK} onClick={()=>setSelected(e)}>Get tickets →</button></div></div></article>)}
      {!networkOK&&!loading&&previews.filter(e=>e.name.toLowerCase().includes(search.toLowerCase())&&(filter==='All'||category(e.name)===filter)).map(e=><article className="card preview" key={e.name}><Art name={e.name}/><div className="card-body"><div className="meta"><span>{category(e.name)}</span><span>Demo preview</span></div><h3>{e.name}</h3><p>Connect the local blockchain to load availability and dates.</p><div className="card-bottom"><strong>{e.price}</strong><button disabled className="primary">Offline</button></div></div></article>)}</div>
      {visible.length===0&&<div className="empty">{loading?'Reading events from the blockchain…':networkOK?'No matching events.':'Demo catalog only. Deploy the contract to enable ticket purchases.'}</div>}</section>
      {page==='home'&&<section className="metrics" aria-label="Security highlights"><div><Icon name="shield"/><span><strong>31 / 31</strong><small>Local contract tests passed</small></span></div><div><Icon name="scan"/><span><strong>Anti-fraud</strong><small>Replay and duplicate checks</small></span></div><div><Icon name="lock"/><span><strong>Escrow payments</strong><small>Contract-based payment protection</small></span></div><div><Icon name="blocks"/><span><strong>Verified ownership</strong><small>On-chain ticket records</small></span></div></section>}
    </>}
    {page==='tickets'&&<section><div className="section-title"><div><div className="eyebrow">YOUR EXPERIENCES</div><h2>My tickets</h2></div></div>{!account?<div className="empty">Connect your local test wallet to view tickets.<br/><button className="primary" onClick={connect}>Connect wallet</button></div>:tickets.length===0?<div className="empty">{networkOK?'No tickets found for this wallet.':'Ticket records unavailable while offline.'} <button className="primary" onClick={explore}>Discover events</button></div>:<div className="cards">{tickets.map(t=><article className="card" key={String(t.id)}><Art name={events.find(e=>e.id===t.eventId)?.name||'Event'}/><div className="card-body"><div className="meta"><span>On-chain ticket #{String(t.id)}</span><span>{t.refunded?'Refunded':events.find(e=>e.id===t.eventId)?.cancelled?'Cancelled':t.used?'Used':'Owned'}</span></div><h3>{events.find(e=>e.id===t.eventId)?.name||`Event #${t.eventId}`}</h3><p>Wallet: {short(account)} · ownership V{String(t.version)}</p><p className="muted">Entry QR, resale and refund actions will be added in the next interface modules.</p></div></article>)}</div>}</section>}
    {page==='security'&&<section className="info-page"><div className="eyebrow">SECURITY BY DESIGN</div><h2>How SecureTicket X works</h2><p>SmartGate verifies expiring wallet signatures and prevents repeated check-ins. SmartCommerce holds test payments in escrow, and SmartResale transfers ticket ownership at face value.</p><div className="trust">{benefits.map(b=><div key={b.title}><span className="feature-icon"><Icon name={b.icon}/></span><div><strong>{b.title}</strong><small>{b.text}</small></div></div>)}</div><p>31 local contract tests passed. This is a test-network prototype, not an audited production service. Dynamic QR and scanner interfaces are not yet implemented.</p><button className="primary" onClick={explore}>Explore events →</button></section>}
    {(page==='marketplace'||page==='organizer')&&<section className="info-page"><div className="eyebrow">NEXT RELEASE · IN DEVELOPMENT</div><h2>{page==='marketplace'?'SmartResale Marketplace':'Organizer Dashboard'}</h2><p>{page==='marketplace'?'The contract supports protected face-value resale and ownership updates. The marketplace interface is not connected yet.':'Event creation, payment settlement and scanner permissions are available in the smart contract. The organizer dashboard is not connected yet.'}</p><button className="primary" onClick={()=>navigate(page==='marketplace'?'tickets':'events')}>{page==='marketplace'?'View my tickets':'Explore events'} →</button></section>}
    <footer><a className="brand" href="#home" onClick={e=>{e.preventDefault();navigate('home')}}><img className="logo" src="/brand/logo.webp" alt=""/><span>SecureTicket <b>X</b></span></a><span>Blockchain ticketing · Anti-fraud · University prototype</span><button onClick={()=>navigate('security')}>Security &amp; information</button></footer></main>
    {selected&&<div className="overlay" onClick={()=>!busy&&setSelected(undefined)}><section className="dialog" role="dialog" aria-modal="true" aria-label="Ticket checkout" onClick={e=>e.stopPropagation()}><button className="close" disabled={busy} onClick={()=>setSelected(undefined)} aria-label="Close">×</button><div className="eyebrow">SECURE CHECKOUT</div><h2>{selected.name}</h2><p>{dateLabel(selected.start)}</p><div className="checkout"><span>Ticket price</span><strong>{priceLabel(selected.price)}</strong></div><p>{selected.price>0n?'Your test payment is held in escrow. The contract supports refunds if the event is cancelled.':'Reserve one free ticket for your wallet.'} Network fees are separate.</p><p className="muted">Use only a dedicated local test wallet. No real funds.</p><button className="primary full" disabled={busy||!networkOK} onClick={()=>account?void buy(selected):void connect()}>{busy?'Processing…':account?'Confirm ticket':'Connect wallet first'}</button>{error&&<div className="notice error" role="alert">{error}</div>}{message&&<p role="status">{message}</p>}</section></div>}
  </>;
}
